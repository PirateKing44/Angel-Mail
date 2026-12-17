// What the owner changed in an agent's draft before sending it (handoff 02, the feedback loop): the
// subject, who it goes to, and the text paragraph by paragraph. Pure; the queue stores the result
// and agents read it through get_draft_review and get_writing_feedback.

import { htmlToText } from "./mime.ts";
import type { OutgoingMail, Person } from "./types.ts";

export type ParagraphChange =
  | { op: "same"; text: string }
  | { op: "added"; text: string }
  | { op: "removed"; text: string }
  | { op: "changed"; before: string; after: string };

export type ReviewDiff = {
  edited: boolean;
  subject: { before: string; after: string } | null;
  recipientsAdded: string[];
  recipientsRemoved: string[];
  paragraphs: ParagraphChange[]; // the whole text, in order, so the before and after read top to bottom
  changedParagraphs: number; // added + removed + changed
  summary: string; // "you changed the subject and 2 paragraphs"
};

// The words of an email as paragraphs: one per non-empty line, without the quoted thread or the
// signature (both are added around the writer's text and would only show up as noise).
export function paragraphs(html: string): string[] {
  const own = html.split(/<div[^>]*class=["'][^"']*gmail_(quote|signature)[^"']*["']/i)[0];
  return htmlToText(own)
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// Longest common subsequence over paragraphs; neighbouring removed + added pairs become "changed".
export function diffParagraphs(a: string[], b: string[]): ParagraphChange[] {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const raw: ParagraphChange[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (raw.push({ op: "same", text: a[i] }), i++, j++);
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) raw.push({ op: "removed", text: a[i++] });
    else raw.push({ op: "added", text: b[j++] });
  }
  while (i < n) raw.push({ op: "removed", text: a[i++] });
  while (j < m) raw.push({ op: "added", text: b[j++] });
  // Pair up a run of removals followed by a run of additions as edits of the same paragraphs.
  const out: ParagraphChange[] = [];
  for (let k = 0; k < raw.length; ) {
    if (raw[k].op !== "removed") (out.push(raw[k]), k++);
    else {
      const removed: string[] = [];
      while (k < raw.length && raw[k].op === "removed") removed.push((raw[k++] as { text: string }).text);
      const added: string[] = [];
      while (k < raw.length && raw[k].op === "added") added.push((raw[k++] as { text: string }).text);
      const pairs = Math.min(removed.length, added.length);
      for (let p = 0; p < pairs; p++) out.push({ op: "changed", before: removed[p], after: added[p] });
      for (const t of removed.slice(pairs)) out.push({ op: "removed", text: t });
      for (const t of added.slice(pairs)) out.push({ op: "added", text: t });
    }
  }
  return out;
}

const emails = (ps: Person[]) => ps.map((p) => p.email.trim().toLowerCase()).filter(Boolean);

export function reviewDiff(agent: OutgoingMail, final: OutgoingMail): ReviewDiff {
  const before = new Set([...emails(agent.to), ...emails(agent.cc), ...emails(agent.bcc)]);
  const after = new Set([...emails(final.to), ...emails(final.cc), ...emails(final.bcc)]);
  const recipientsAdded = [...after].filter((e) => !before.has(e));
  const recipientsRemoved = [...before].filter((e) => !after.has(e));
  const subject = agent.subject.trim() !== final.subject.trim() ? { before: agent.subject, after: final.subject } : null;
  const paras = diffParagraphs(paragraphs(agent.html), paragraphs(final.html));
  const changedParagraphs = paras.filter((p) => p.op !== "same").length;
  const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] || "");
  const changed = [subject ? "the subject" : "", changedParagraphs ? `${changedParagraphs} ${changedParagraphs === 1 ? "paragraph" : "paragraphs"}` : ""].filter(Boolean);
  const clauses = [
    changed.length ? `changed ${and(changed)}` : "",
    recipientsAdded.length ? `added ${and(recipientsAdded)}` : "",
    recipientsRemoved.length ? `removed ${and(recipientsRemoved)}` : "",
  ].filter(Boolean);
  const edited = clauses.length > 0;
  const summary = edited ? `you ${clauses.length > 1 ? `${clauses.slice(0, -1).join(", ")}, and ${clauses[clauses.length - 1]}` : clauses[0]}` : "sent as written";
  return { edited, subject, recipientsAdded, recipientsRemoved, paragraphs: paras, changedParagraphs, summary };
}
