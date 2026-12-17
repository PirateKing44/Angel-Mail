import type { Person } from "./types.ts";
import { parsePerson } from "./mime.ts";

// A bubble turned back into text, "Name <email>", so it can be edited and read back the same way.
// A name with a comma (or other address punctuation) is quoted, as in a mail header.
export function personText(p: Person): string {
  if (!p.name) return p.email;
  const name = /[",;<>@]/.test(p.name) ? `"${p.name.replace(/"/g, "")}"` : p.name;
  return `${name} <${p.email}>`;
}

// True while a quote is still open, so a comma typed inside "Lee, Jordan" does not end the entry.
export const openQuote = (s: string) => (s.match(/"/g) || []).length % 2 === 1;

// Typed or pasted text into people. Splits on commas, semicolons and new lines outside quotes and,
// unlike parsePeople, keeps entries that aren't valid addresses so a typo shows as a red bubble.
export function textPeople(raw: string): Person[] {
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === "," || ch === ";" || ch === "\n")) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  return parts
    .map((x) => x.trim())
    .filter(Boolean)
    .map(parsePerson)
    .filter((p) => p.email);
}

// Dragging a bubble from one of To, Cc and Bcc to another (or to a new place in the same one).
export type RecipientField = "to" | "cc" | "bcc";
export type Recipients = Record<RecipientField, Person[]>;
export const RECIPIENT_FIELDS: RecipientField[] = ["to", "cc", "bcc"];
export const FIELD_LABEL: Record<RecipientField, string> = { to: "To", cc: "Cc", bcc: "Bcc" };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Takes the person with `email` out of `from` and puts them in `to` before the bubble at `index`
// (counted in `to` as it is shown, the person still in place; past the end or unset = last). Anyone
// in `to` with the same address goes, so nobody is there twice. Returns the same object when
// nothing changes (the person isn't in `from`, or was dropped where they already were).
export function moveRecipient(r: Recipients, email: string, from: RecipientField, to: RecipientField, index?: number): Recipients {
  const person = r[from].find((p) => same(p.email, email));
  if (!person) return r;
  const target = r[to];
  let at = index === undefined ? target.length : Math.max(0, Math.min(index, target.length));
  // Everyone at the address leaves the target list; the insertion point keeps its place among the rest.
  at -= target.slice(0, at).filter((p) => same(p.email, email)).length;
  const rest = target.filter((p) => !same(p.email, email));
  const placed = [...rest.slice(0, at), person, ...rest.slice(at)];
  if (from === to && placed.length === target.length && placed.every((p, i) => p === target[i])) return r;
  const next = { ...r, [to]: placed };
  if (from !== to) next[from] = r[from].filter((p) => !same(p.email, email));
  return next;
}
