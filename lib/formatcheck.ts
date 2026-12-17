// The format check (docs/ROADMAP.md M2.5, MODELS 4.4, BAKEOFF 3 fix 1): every draft, whoever wrote it
// (a model through the API, a worker's Claude Code, the Mac app), goes through this before it is shown.
// In the bake-off one model collapsed the line breaks into double spaces in one draft and wrote a
// literal "\n" for each break in another; every judge marked both down, whatever the words. So: a
// literal \n becomes a line break, a greeting or sign-off that runs into the text gets its own line,
// markdown comes out of what is a plain-text email, and a signature block the model added (Send adds
// the real one) is taken off. What it can't fix it says, for the "Check:" line under the draft.
// Pure; lib/skills/draft.ts runs it before the fact check (lib/factcheck.ts).

export type FormatResult = {
  body: string;
  fixed: string[]; // what was repaired: "literal \n", "line breaks", "greeting", "sign-off", "markdown", "signature"
  flags: string[]; // what couldn't be, as notes for the owner (under 140 characters each)
};

// Openings and closings people actually use, so code can find where a line break belongs.
const GREETING = /^((?:hi|hello|hey|hiya|dear|greetings|morning|good (?:morning|afternoon|evening))\b[^\n,!.:;]{0,60}[,!:;]|(?:hi|hello|hey|hiya)!?)[ \t]+(?=\S)/i;
const SIGN_OFFS = [
  "thanks so much",
  "thanks again",
  "thanks",
  "thank you",
  "many thanks",
  "best wishes",
  "best regards",
  "kind regards",
  "warm regards",
  "warmest regards",
  "regards",
  "best",
  "cheers",
  "talk soon",
  "speak soon",
  "all the best",
  "warmly",
  "sincerely",
  "yours",
  "take care",
  "thx",
];
const SIGN_OFF = new RegExp(`([.!?])[ \\t]+((?:${SIGN_OFFS.join("|")})[,!.]?)(?:[ \\t]+(\\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}[\\p{L}'’-]+)?))?[ \\t]*$`, "iu");
const SIGN_OFF_LINE = new RegExp(`^(?:${SIGN_OFFS.join("|")})[,!.]?$`, "i");

// A line that belongs to a signature block rather than the email: a phone, a link, an address, a
// "Title | Company" line.
const CONTACT_LINE = /(?:https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+\b|\+?\d[\d\s().-]{7,}\d|\s[|•·]\s|^(?:tel|phone|mobile|cell|m|t|e|w)\s*[:.]\s)/i;

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function formatCheck(input: string, o: { name?: string; signature?: string } = {}): FormatResult {
  const fixed: string[] = [];
  const flags: string[] = [];
  let body = String(input ?? "").replace(/\r\n?/g, "\n");

  // 1. A literal "\n" (or "\\n", "\r\n") where a line break should be.
  if (/\\+(?:r\\+)?n/.test(body)) {
    body = body.replace(/\\+(?:r\\+)?n/g, "\n").replace(/\\+t/g, " ");
    fixed.push("literal \\n");
  }

  // 2. Paragraph breaks collapsed into runs of spaces: only when the text has no line break at all.
  const hadBreaks = body.trim().includes("\n");
  if (!hadBreaks && (body.match(/[,.!?:;][ \t]{2,}(?=\S)/g) || []).length >= 1) {
    body = body.replace(/([,.!?:;])[ \t]{2,}(?=\S)/g, "$1\n\n");
    fixed.push("line breaks");
  }

  // 3. Markdown in what goes out as plain text.
  const md = body;
  body = body
    .replace(/^```[^\n]*\n?/gm, "")
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t: string, u: string) => (norm(t) === norm(u) || norm(t) === norm(u.replace(/^https?:\/\//, "")) ? u : `${t} (${u})`))
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/__([^_\n]+?)__/g, "$1")
    .replace(/(^|[\s(])\*(?![\s*])([^*\n]+?)\*(?=[\s).,!?:;]|$)/gm, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^[ \t]*[*+][ \t]+/gm, "- ");
  if (body !== md) fixed.push("markdown");

  // 4. A greeting that runs straight into the first sentence: "Hi Sam, Thanks for…".
  const g = GREETING.exec(body);
  if (g && !/^\S+$/.test(body.slice(g[0].length).split("\n")[0] || "")) {
    body = `${g[1]}\n\n${body.slice(g[0].length)}`;
    fixed.push("greeting");
  }

  // 5. A sign-off on the same line as the last sentence: "…let me know. Thanks, Sam". Only when a name
  // follows it or the text came with no line breaks at all, so "Sounds good. Thanks!" stays as written.
  {
    const lines = body.split("\n");
    const last = lines.length - 1;
    const s = SIGN_OFF.exec(lines[last]);
    if (s && (s[3] || !hadBreaks)) {
      const head = lines[last].slice(0, s.index + 1);
      lines[last] = `${head}\n\n${s[2]}${s[3] ? `\n${s[3]}` : ""}`;
      body = lines.join("\n");
      fixed.push("sign-off");
    }
    // "Best,\n\nSam" (a collapsed break put back one blank line too many): the name sits under it.
    const tailFix = new RegExp(`\\n((?:${SIGN_OFFS.join("|")})[,!.]?)\\n\\n(\\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}[\\p{L}'’-]+)?)$`, "iu");
    if (tailFix.test(body)) {
      body = body.replace(tailFix, "\n$1\n$2");
      fixed.push("sign-off");
    }
    // "Thanks, Sam" as its own last line, when Sam is the owner: the name goes under it.
    const first = (o.name || "").trim().split(/\s+/)[0];
    const ls = body.split("\n");
    const end = ls[ls.length - 1];
    const own = first ? new RegExp(`^((?:${SIGN_OFFS.join("|")})[,!.]?)[ \\t]+(${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})$`, "i").exec(end.trim()) : null;
    if (own) {
      ls[ls.length - 1] = `${own[1]}\n${own[2]}`;
      body = ls.join("\n");
      fixed.push("sign-off");
    }
  }

  // 6. A signature block (Send adds the real one): the saved signature's own lines at the end, and
  // after a sign-off and the name under it, whatever follows (title, company, phone, links); with no
  // sign-off, contact lines under the owner's name. A reply that ends with a link someone asked for
  // keeps it. Then a closing paragraph written twice.
  {
    const lines = body.split("\n");
    const sig = new Set(
      String(o.signature || "")
        .split("\n")
        .map(norm)
        .filter((l) => l.length > 2),
    );
    const full = norm(o.name || "");
    const first = full.split(" ")[0] || "";
    const isName = (l: string) => {
      const n = norm(l);
      return !!n && (n === first || n === full || (/^\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*){0,2}$/u.test(l.trim()) && n.split(" ").length <= 3));
    };
    let cut = 0;
    const drop = (from: number) => {
      cut += lines.length - from;
      lines.length = from;
    };
    const tail = Math.max(0, lines.length - 10);
    let signOff = -1;
    for (let i = lines.length - 1; i >= tail; i--) if (SIGN_OFF_LINE.test(norm(lines[i]))) {
      signOff = i;
      break;
    }
    if (signOff >= 0) {
      const keep = signOff + 1 < lines.length && isName(lines[signOff + 1]) ? signOff + 2 : signOff + 1;
      const rest = lines.slice(keep).filter((l) => norm(l));
      const block = rest.length > 0 && rest.length <= 6 && rest.every((l) => l.trim().length <= 70 && !/^p\.?\s?s\b/i.test(l.trim()) && !/[.?!]$/.test(l.trim()) || CONTACT_LINE.test(l));
      if (block) drop(keep);
    } else if (first) {
      const at = lines.findIndex((l, i) => i >= tail && (norm(l) === first || norm(l) === full));
      if (at > 0) {
        let end = lines.length;
        while (end > at + 1 && (CONTACT_LINE.test(lines[end - 1]) || !norm(lines[end - 1]))) end--;
        if (end < lines.length) drop(end);
      }
    }
    while (lines.length > 1 && (sig.has(norm(lines[lines.length - 1])) || !norm(lines[lines.length - 1]))) {
      if (norm(lines[lines.length - 1])) cut++;
      lines.pop();
    }
    body = lines.join("\n");
    if (cut) fixed.push("signature");
    // The same closing paragraph twice.
    const paras = body.split(/\n{2,}/);
    if (paras.length >= 3 && norm(paras[paras.length - 1]) === norm(paras[paras.length - 2])) {
      paras.pop();
      body = paras.join("\n\n");
      if (!fixed.includes("signature")) fixed.push("signature");
    }
  }

  body = body
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // What's left that code can't put right.
  if (!body.includes("\n") && body.length > 320) flags.push("It came back as one block of text: check the line breaks before sending.");
  if (/^\s*\|.*\|\s*$/m.test(body) && /^\s*\|?\s*:?-{3,}/m.test(body)) flags.push("It has a table, which plain email won't show: rewrite it as lines.");
  return { body, fixed: [...new Set(fixed)], flags };
}

// An answer about the model's own situation instead of an email. In the bake-off's round 2, 7 of 32
// GPT-5.6 Sol answers through the Codex CLI were "Sterling Mail isn't connected in this session, so I
// couldn't create the draft.": the agent rule the app installs in ~/.codex/AGENTS.md (lib/agentdocs.ts)
// told it to draft only through the app's MCP server. The format and fact checks passed every one as a
// draft. Both signs together, so an email that says "I can't send the drawings" stays an email.
const ABOUT_ITSELF = /\b(?:(?:in|for) this session|mcp\b|review queue|agent drafts|review_url|as an ai\b|(?:ai|large) language model|(?:the|a|any) mail tool)/i;
const CANT_WRITE = /\b(?:i|we)\s+(?:can(?:not|['’]t)|couldn['’]t|am unable to|was unable to|won['’]t be able to)\s+(?:\w+\s+){0,3}?(?:create|write|draft|save|place|send|access|prepare)\b[^.\n]{0,40}\b(?:draft|email|reply|message)s?\b/i;
export const notAnEmail = (body: string): boolean => ABOUT_ITSELF.test(body) && CANT_WRITE.test(body);
