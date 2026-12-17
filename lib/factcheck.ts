// The fact check (docs/ROADMAP.md M2.5, MODELS 4.2 and 4.4, BAKEOFF 2.2): before a draft is shown,
// every price, date, time, length of time, percentage, link, address, phone number and name in it
// must come from somewhere the owner stands behind: the conversation, the owner's notes, the voice
// file or the identity profile's facts. One that doesn't becomes a bracket placeholder ("[price]") listed in
// `unsure`, the convention the draft prompt already asks the model to follow, instead of going out
// quietly. Commitments too ("I'll send it Friday", "we can do $5k"): in the bake-off one model promised
// to "check it myself before it goes live", lifted from an old email of the owner's but not in the
// notes, and another promised to confirm with someone the notes never named. A promise only counts as
// the owner's when it is in the notes or the owner's own words; one that only echoes the other side's
// request, or nobody's words, is the model's. Code settles what it can (extract and match); the ones
// it can't are `open`, for an optional model pass (lib/skills/factcheck.ts) that only answers yes or
// no per promise; without one they are flagged like the rest. The owner's sent examples are never a
// source: they teach the voice, not the facts of this email. Pure; lib/skills/draft.ts runs it.

import type { DraftAsk, Writer } from "./voice.ts";

// Where support can come from. `own` is what the owner wrote or stands behind (their messages in
// the conversation, the voice file, the profile's facts and context unless an agent wrote that profile,
// lib/identity.ts `by`); `others` what the other side
// wrote; `people` names and addresses of everyone in it; `dates` when each message was sent, so a
// draft that says "as I wrote on 14 October" isn't given a [date] (bake-off round 2: 3 of 5 drafts in
// one case). They count as that month and day only, never as a weekday, or any weekday would pass in
// a long thread. Optional: a check carried by an older job has none.
export type FactSources = { notes: string; own: string[]; others: string[]; people: string[]; now: number; dates?: number[] };

export function factSources(ask: DraftAsk, writer: Writer, now: number, extra: { account?: string } = {}): FactSources {
  return {
    notes: ask.notes || "",
    own: [...ask.thread.filter((m) => m.fromMe).map((m) => m.text), writer.voice, ...(writer.unverified ? [] : [writer.context, writer.about, ...writer.facts])].filter(Boolean),
    others: [ask.subject, ...ask.thread.filter((m) => !m.fromMe).map((m) => `${m.from}\n${m.text}`)].filter(Boolean),
    people: [writer.name, extra.account || "", ...ask.to.flatMap((p) => [p.name, p.email]), ...ask.thread.map((m) => m.from)].filter(Boolean),
    now,
    dates: ask.thread.map((m) => m.date).filter((d) => Number.isFinite(d)),
  };
}

// ── Claims ───────────────────────────────────────────────────────────────────────────────────────

export type ClaimKind = "price" | "percent" | "date" | "time" | "duration" | "link" | "email" | "phone" | "name";
export type Claim = { kind: ClaimKind; text: string; start: number; end: number; keys: string[] };

const PLACEHOLDER: Record<ClaimKind, string> = {
  price: "[price]",
  percent: "[number]",
  date: "[date]",
  time: "[time]",
  duration: "[how long]",
  link: "[link]",
  email: "[email]",
  phone: "[phone]",
  name: "[name]",
};
const KIND_WORD: Record<ClaimKind, string> = { price: "price", percent: "number", date: "date", time: "time", duration: "length of time", link: "link", email: "address", phone: "phone number", name: "name" };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH_RE = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAY_RE = "(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const monthOf = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const dayOf = (s: string) => DAYS.indexOf(s.slice(0, 3).toLowerCase());

// The same date said other ways: a month and day also counts as its weekday (in the year around
// `now`), "tomorrow" as tomorrow's weekday and date.
function mdKeys(m: number, d: number, now: number): string[] {
  const y = new Date(now).getUTCFullYear();
  // The nearest such date to now (an email in December about January 3 means next year's).
  const cands = [y - 1, y, y + 1].map((yy) => Date.UTC(yy, m - 1, d));
  const t = cands.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
  return [`md:${m}-${d}`, `dow:${new Date(t).getUTCDay()}`];
}
const relKeys = (days: number, now: number, word: string) => {
  const t = new Date(now + days * 86400_000);
  return [`rel:${word}`, `dow:${t.getUTCDay()}`, `md:${t.getUTCMonth() + 1}-${t.getUTCDate()}`];
};

// Money: "$5k", "$5,000.00", "USD 500", "500 dollars", "€300", "5k".
function money(raw: string): number | null {
  const m = /(\d(?:[\d,]*\d)?(?:\.\d+)?)\s*([kKmM])?\b/.exec(raw);
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  if (m[2]) n *= /k/i.test(m[2]) ? 1000 : 1_000_000;
  return Math.round(n * 100) / 100;
}

// Minutes after midnight, folded onto 12 hours ("3pm", "15:00" and "3:00" are one time).
function clock(h: number, min: number, ap: string | undefined): number | null {
  if (h > 23 || min > 59) return null;
  let hh = h;
  if (ap) {
    const pm = /^p/i.test(ap);
    if (h < 1 || h > 12) return null;
    hh = (h % 12) + (pm ? 12 : 0);
  }
  return (hh * 60 + min) % 720;
}

const linkKey = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[)\].,;:!?'"]+$/, "")
    .replace(/\/+$/, "");
const hostOf = (key: string) => key.split(/[/?#]/)[0];

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numberOf = (s: string) => (/^\d/.test(s) ? Number(s) : NUMBER_WORDS.indexOf(s.toLowerCase()));
const COUNT = `(\\d{1,3}|${NUMBER_WORDS.slice(1).join("|")})`;
const DURATION = new RegExp(`\\b${COUNT}(?:[ \\t]?(?:to|-|–|or)[ \\t]?${COUNT})?[ \\t-]+(?:working[ \\t]+)?(day|week|month|year)s?\\b`, "gi");

// Words that start with a capital but aren't names.
const NOT_NAMES = new Set(
  (
    "i i'm i'll i've i'd im ill ive id ok okay thanks thank hi hello hey dear best regards cheers yes no sure great happy sorry please " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "mon tue wed thu fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec today tomorrow tonight " +
    "am pm et pt ct mt est pst cst mst edt pdt utc gmt bst cet re fwd fw ps p.s cc bcc asap fyi eod eow tbd n/a pdf faq " +
    "the a an and or but so if when we you he she they it this that these those my our your his her their its there here what which who how why " +
    "also just let looking glad hope good morning afternoon evening all talk speak warmly sincerely kind warm many " +
    "zoom google meet slack teams microsoft calendly gmail outlook docs drive sheets notion figma linkedin whatsapp iphone mac pdf " +
    "christmas xmas easter halloween thanksgiving hanukkah chanukah diwali eid ramadan passover boxing new year eve day"
  ).split(" "),
);
// Words after which a capitalised word is someone's name or company: "with Jen", "at Cedar Law".
const notName = (w: string) => NOT_NAMES.has(w.toLowerCase().replace(/’/g, "'").replace(/'s$/, ""));
const NAME_CUE = /\b(?:with|from|to|ask|asked|cc|cc'd|copy|copying|call|called|told|tell|per|via|at|and|by|for|thank|thanks|met|meet|meeting|introduce|introducing|loop in|looping in)\s+$/i;
const CAPS = /\p{Lu}[\p{L}'’-]*(?:\s+(?:&\s+)?\p{Lu}[\p{L}'’-]*){0,2}/gu;

// Every claim in `text`, outside existing [placeholders]. Overlaps resolve to the first kind found:
// emails, links, phones, dates, times, money, percentages, lengths of time, then names.
export function extractClaims(text: string, now: number, opts: { names?: boolean } = {}): Claim[] {
  const out: Claim[] = [];
  const taken: [number, number][] = [];
  const free = (s: number, e: number) => !taken.some(([a, b]) => s < b && e > a);
  // Bracketed placeholders are already the model saying "I don't know".
  for (const m of text.matchAll(/\[[^\]\n]{1,60}\]/g)) taken.push([m.index!, m.index! + m[0].length]);
  const add = (kind: ClaimKind, start: number, raw: string, keys: string[]) => {
    const end = start + raw.length;
    if (!keys.length || !free(start, end)) return;
    taken.push([start, end]);
    out.push({ kind, text: raw, start, end, keys });
  };
  const each = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    for (const m of text.matchAll(re)) fn(m);
  };

  each(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, (m) => add("email", m.index!, m[0], [`email:${m[0].toLowerCase()}`]));
  each(/\b(?:https?:\/\/|www\.)[^\s<>()]+[^\s<>().,;:!?'"]/gi, (m) => add("link", m.index!, m[0], [`link:${linkKey(m[0])}`]));
  each(/\b(?:[a-z0-9-]+\.)+(?:com|co|io|org|net|dev|app|ai|me|us|uk|ca|de|fr|nl|au|biz|info|so|to|ly|link|page|site|studio|xyz)(?:\/[^\s<>()]*[^\s<>().,;:!?'"])?\b/gi, (m) => {
    if (text[m.index! - 1] === "@") return;
    add("link", m.index!, m[0], [`link:${linkKey(m[0])}`]);
  });
  // Dates before phones: "2026-11-04" and "11/04/2026" aren't phone numbers.
  each(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => add("date", m.index!, m[0], mdKeys(Number(m[2]), Number(m[3]), now)));
  each(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g, (m) => {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a < 1 || a > 12 || b < 1 || b > 31) return;
    add("date", m.index!, m[0], mdKeys(a, b, now));
  });
  each(/(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)\s?|\b\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}\b/g, (m) => {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 7) return;
    add("phone", m.index!, m[0], [`phone:${digits.slice(-9)}`]);
  });
  // A month and its day on one line: "starting September.\n3. Tomasz…" is a list, not 3 September
  // (bake-off round 2: the placeholder ate item 3's number and its line break).
  each(new RegExp(`\\b(${MONTH_RE})\\.?[ \\t]+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "gi"), (m) => add("date", m.index!, m[0], mdKeys(monthOf(m[1]), Number(m[2]), now)));
  each(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ \\t]+(?:of[ \\t]+)?(${MONTH_RE})\\b`, "gi"), (m) => add("date", m.index!, m[0], mdKeys(monthOf(m[2]), Number(m[1]), now)));
  each(new RegExp(`\\b(${DAY_RE})\\b`, "gi"), (m) => {
    // "Mon"/"Sat" etc. only as a capitalised word, "may"/"sun" never on their own.
    if (m[0].length <= 3 && !/^\p{Lu}/u.test(m[0])) return;
    add("date", m.index!, m[0], [`dow:${dayOf(m[1])}`]);
  });
  each(/\b(tomorrow|tonight|next (?:week|month)|end of (?:the )?(?:day|week|month)|eod|eow)\b/gi, (m) => {
    const w = m[1].toLowerCase().replace(/^end of (?:the )?/, "end of ");
    if (w === "tomorrow") add("date", m.index!, m[0], relKeys(1, now, w));
    else if (w === "tonight") add("date", m.index!, m[0], relKeys(0, now, w));
    else add("date", m.index!, m[0], [`rel:${w === "eod" ? "end of day" : w === "eow" ? "end of week" : w}`]);
  });
  each(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])(?:\.\s?m\.|\s?m\b)/gi, (m) => {
    const t = clock(Number(m[1]), Number(m[2] || 0), m[3]);
    if (t !== null) add("time", m.index!, m[0], [`time:${t}`]);
  });
  each(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (m) => {
    const t = clock(Number(m[1]), Number(m[2]), undefined);
    if (t !== null) add("time", m.index!, m[0], [`time:${t}`]);
  });
  each(/\b(noon|midday|midnight)\b/gi, (m) => add("time", m.index!, m[0], ["time:0"]));
  each(/(?:[$€£¥]\s?\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?[kKmM]\b)?|\b(?:usd|eur|gbp|cad|aud)\s?\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?[kKmM]\b)?|\b\d(?:[\d,]*\d)?(?:\.\d+)?\s?(?:[kK]\b|(?:dollars|euros|pounds|bucks|usd|eur|gbp)\b))/gi, (m) => {
    const n = money(m[0]);
    if (n !== null) add("price", m.index!, m[0], [`price:${n}`]);
  });
  each(/\b\d+(?:\.\d+)?\s?(?:%|percent\b)/gi, (m) => add("percent", m.index!, m[0], [`pct:${Number(/[\d.]+/.exec(m[0])![0])}`]));
  // How long: "8 weeks", "eight weeks", "10 to 12 weeks", "a 5-year guarantee". In the bake-off's
  // round 2 three of five drafts quoted "eight weeks" from an old email to someone else.
  each(DURATION, (m) => add("duration", m.index!, m[0], [m[1], m[2]].filter(Boolean).map((n) => `dur:${numberOf(n)}-${m[3].toLowerCase()}`)));

  if (opts.names !== false) {
    // A greeting's name ("Hi Jen,") and capitalised words after a cue ("with Jen at Cedar Law"),
    // or two or three capitalised words together in the middle of a sentence.
    const g = /^(?:hi|hello|hey|dear|morning)\s+(\p{Lu}[\p{L}'’-]+)/iu.exec(text);
    if (g) add("name", g.index + g[0].length - g[1].length, g[1], [`name:${g[1].toLowerCase()}`]);
    for (const m of text.matchAll(CAPS)) {
      const start = m.index!;
      const words = m[0].split(/\s+/).filter((w) => w !== "&");
      const before = text.slice(Math.max(0, start - 30), start);
      const sentenceStart = /(^|[.!?:]\s+|\n\s*|["“(]\s*)$/.test(before);
      const realWords = words.filter((w) => !notName(w));
      if (!realWords.length) continue;
      const cued = NAME_CUE.test(before);
      let s = start;
      let raw = m[0];
      const drop = () => {
        const next = raw.split(/\s+/)[1];
        const cut = next ? raw.indexOf(next, raw.split(/\s+/)[0].length) : -1;
        if (cut <= 0) return false;
        s += cut;
        raw = raw.slice(cut);
        return true;
      };
      // At the start of a sentence the first word is capitalised anyway ("Could Dana…"): the rest
      // may be a name. A lone capitalised word there, uncued, isn't one.
      if (!cued && sentenceStart && !drop()) continue;
      // Uncued, not an acronym ("PDF", "Q4").
      if (!cued && raw.split(/\s+/).every((w) => w === w.toUpperCase())) continue;
      // Trim leading words that aren't names ("Thanks Jen" → "Jen").
      while (raw && notName(raw.split(/\s+/)[0]) && drop());
      const ws = raw.split(/\s+/).filter((w) => w !== "&" && !notName(w));
      if (!ws.length) continue;
      add("name", s, raw, ws.map((w) => `word:${w.toLowerCase().replace(/[’']s$/, "")}`));
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

// ── Commitments ──────────────────────────────────────────────────────────────────────────────────

export type Commitment = { text: string; start: number; end: number; words: string[] };

// First-person promises and offers. Refusals ("I can't") aren't promises.
const PROMISE = /\b(?:i['’]ll|i will|i['’]m going to|i am going to|i can|i could|i['’]d be happy to|i['’]m happy to|happy to|we['’]ll|we will|we['’]re going to|we are going to|we can|we could|we['’]d be happy to|we['’]re happy to|let me|i promise|i['’]ll make sure|i commit|count on (?:me|us)|you have my word)\b(?!['’]t|not| not|\s+(?:need|have) to\b)/gi;
// Not promises (bake-off round 2): a limit ("nine weeks is the earliest we can do", "as soon as we
// can"), a condition ("before I can confirm", "if we can"), and a need ("I'll need to check", excluded
// above). The first was bracketed though it was the owner's notes word for word.
const LIMIT_BEFORE = /\b(?:earliest|soonest|latest|fastest|quickest|best|most|least|all|only|as (?:soon|much|many|quickly|fast|early|well) as)\s+(?:that\s+)?$/i;
const CONDITION_BEFORE = /\b(?:before|until|till|unless|if|once|when|whether|so that)\s+$/i;
const SOFT = new Set(
  "know back look looking posted touch think review read reply respond check see soon shortly asap today later chat talk get keep let you your this that it them over take have give update updated thoughts again more help questions question anything else need".split(" "),
);
const STOP = new Set(
  "the and for you your with this that these those them they their its it's are was were been being have has had will would can could should shall may might must just also very really then than there here what when where which who how why our ours out into onto upon about after before over under again more most some such only own same both each few other any all not but yes sure okay well get got make made do does did doing done going able happy glad i'll i'm we'll we're let me us my mine".split(" "),
);

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^a-z0-9$€£'%]+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w));
const stem = (w: string) => w.replace(/(?:ing|ed|es|s)$/, "").slice(0, 7);

// The promise sentences in a draft, with the words that carry them (after the promise itself).
export function findCommitments(text: string): Commitment[] {
  const out: Commitment[] = [];
  // Sentences: a line, cut after . ! or ? that is followed by a space (so "cal.com/sam" and "$5.50"
  // stay whole).
  for (const line of text.matchAll(/[^\n]+/g)) {
    let at = line.index!;
    for (const s of line[0].split(/(?<=[.!?])\s+/)) {
      const start = text.indexOf(s, at);
      at = start + s.length;
      const p = [...s.matchAll(PROMISE)].find((m) => !LIMIT_BEFORE.test(s.slice(0, m.index)) && !CONDITION_BEFORE.test(s.slice(0, m.index)));
      if (!p || /^let me know\b/i.test(s.slice(p.index))) continue;
      if (/^\s*\[.*\]\s*$/.test(s)) continue;
      const w = words(s.slice(p.index + p[0].length)).filter((x) => !SOFT.has(x));
      if (!w.length) continue; // "I'll take a look", "happy to help": nothing to stand behind
      // The promise is its own clause: "The fee is $2,400 and I'll check it myself" brackets only
      // the second half, so the first is checked as facts.
      let from = 0;
      for (const b of s.slice(0, p.index).matchAll(/(?:[,;:]\s+|\s+(?:and|but|so|then)\s+)/gi)) from = b.index! + b[0].length;
      const clause = s.slice(from);
      const t = clause.trim();
      const lead = from + (clause.length - clause.trimStart().length);
      out.push({ text: t, start: start + lead, end: start + lead + t.length, words: w });
    }
  }
  return out;
}

// ── The check ────────────────────────────────────────────────────────────────────────────────────

// A commitment code can't settle, for the model pass.
export type OpenCommitment = { text: string };
export type FactResult = { body: string; unsure: string[]; open: OpenCommitment[]; replaced: Claim[]; flagged: string[] };

// Times the conversation or the notes give without "am", "pm" or a colon: "before 9", "at 2", "half
// past two", "quarter to 4", "ten o'clock". Support only: a draft's "9am" or "2:30pm" is then the same
// time (bake-off round 2 probes; on a 12-hour clock, as `clock` folds them).
const HOUR = `(\\d{1,2}|${NUMBER_WORDS.slice(1).join("|")})`;
const BARE_HOUR = new RegExp(`\\b(?:at|before|by|after|from|until|till|around|about|between|and)[ \\t]+${HOUR}\\b(?![:.,]?\\d|[ \\t]*(?:[ap]\\.?m\\b|%|k\\b|st\\b|nd\\b|rd\\b|th\\b|(?:working[ \\t]+)?(?:days?|weeks?|months?|years?|minutes?|hours?|mins?|hrs?|people|units?|pieces?|of\\b)|${MONTH_RE}\\b))`, "gi");
const SPOKEN = new RegExp(`\\b(?:(half|quarter)[ \\t]+(past|to)[ \\t]+${HOUR}|${HOUR}[ \\t]+o['’]?[ \\t]?clock)\\b`, "gi");
export function spokenTimes(t: string): string[] {
  const out: string[] = [];
  const h12 = (n: string) => numberOf(n) % 12;
  for (const m of t.matchAll(BARE_HOUR)) if (numberOf(m[1]) >= 1 && numberOf(m[1]) <= 12) out.push(`time:${h12(m[1]) * 60}`);
  for (const m of t.matchAll(SPOKEN)) {
    if (m[4]) {
      if (numberOf(m[4]) >= 1 && numberOf(m[4]) <= 12) out.push(`time:${h12(m[4]) * 60}`);
      continue;
    }
    const h = numberOf(m[3]);
    if (h < 1 || h > 12) continue;
    const min = m[1].toLowerCase() === "half" ? 30 : 15;
    out.push(`time:${(((h % 12) * 60 + (m[2].toLowerCase() === "past" ? min : -min)) + 720) % 720}`);
  }
  return out;
}

type Index = { keys: Set<string>; links: Set<string>; hosts: Set<string>; words: Set<string> };
function index(texts: string[], now: number, dates: number[] = []): Index {
  const ix: Index = { keys: new Set(), links: new Set(), hosts: new Set(), words: new Set() };
  for (const d of dates) {
    const t = new Date(d);
    if (Number.isFinite(d)) ix.keys.add(`md:${t.getUTCMonth() + 1}-${t.getUTCDate()}`);
  }
  for (const t of texts) {
    for (const c of extractClaims(t, now, { names: false })) for (const k of c.keys) ix.keys.add(k);
    for (const k of spokenTimes(t)) ix.keys.add(k);
    // Starts only at the start of an address, so a long run of letters is read once (SEC.2).
    for (const m of t.matchAll(/(?<![\w.+-])[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)) ix.hosts.add(m[1].toLowerCase());
    for (const w of t.toLowerCase().split(/[^\p{L}\p{N}'’-]+/u)) if (w) ix.words.add(w.replace(/[’']s$/, ""));
  }
  for (const k of ix.keys) if (k.startsWith("link:")) (ix.links.add(k.slice(5)), ix.hosts.add(hostOf(k.slice(5))));
  // A phone number written in another format is still the same number.
  return ix;
}

function supported(c: Claim, ix: Index): boolean {
  if (c.kind === "name") return c.keys.every((k) => ix.words.has(k.slice(5)));
  // A month and day must be named as such; a weekday or "tomorrow" also matches a date on that day.
  if (c.kind === "date" && c.keys[0].startsWith("md:")) return ix.keys.has(c.keys[0]);
  // Both ends of a range: "10 to 12 weeks" isn't backed by "12 weeks" alone.
  if (c.kind === "duration") return c.keys.every((k) => ix.keys.has(k));
  if (c.kind === "link") {
    const key = c.keys[0].slice(5);
    // A bare domain is fine when anyone in the conversation writes from it.
    return ix.links.has(key) || (!key.includes("/") && ix.hosts.has(key));
  }
  return c.keys.some((k) => ix.keys.has(k));
}

const ratio = (ws: string[], set: Set<string>) => (ws.length ? ws.filter((w) => set.has(stem(w))).length / ws.length : 1);
const stems = (texts: string[]) => new Set(texts.flatMap(words).map(stem));

// How sure code is about one promise: the owner's (notes or own words carry most of it), nobody's
// (hardly any of it is anywhere), or open (it echoes the other side, or only partly the owner).
export const OWN_ENOUGH = 0.5;
export const NOBODY_BELOW = 0.34;
export function judgeCommitment(c: Commitment, s: FactSources): "own" | "nobody" | "open" {
  const own = ratio(c.words, stems([s.notes, ...s.own]));
  if (own >= OWN_ENOUGH) return "own";
  const any = ratio(c.words, stems([s.notes, ...s.own, ...s.others]));
  return any < NOBODY_BELOW ? "nobody" : "open";
}

const quote = (t: string, n = 60) => {
  const s = t.replace(/\s+/g, " ").trim();
  return `“${s.length > n ? `${s.slice(0, n - 1)}…` : s}”`;
};
const cap = (s: string) => s.slice(0, 140);

// Brackets a promise in the body so the owner sees it before sending, with its note.
function bracket(body: string, text: string): string {
  const i = body.indexOf(text);
  return i < 0 ? body : `${body.slice(0, i)}[${text}]${body.slice(i + text.length)}`;
}
// "Placeholders for what isn't in the conversation or your notes: “$12,500” (price), “Nov 16” (date) and 3 more."
export function placeholderNote(cs: Claim[]): string {
  const shown = cs.slice(0, 2).map((c) => `${quote(c.text, 24)} (${KIND_WORD[c.kind]})`);
  return cap(`Placeholders for what isn't in the conversation or your notes: ${shown.join(", ")}${cs.length > 2 ? ` and ${cs.length - 2} more` : ""}.`);
}
export const promiseNote = (text: string) => cap(`A promise you haven't made, in brackets: ${quote(text.replace(/[.!?]+$/, ""))}. Keep it or take it out.`);

// Runs the check over a draft body. Unsupported facts become placeholders; promises that are nobody's
// are bracketed; the ones code can't settle come back `open` (left as written for now).
export function factCheck(body: string, s: FactSources): FactResult {
  const ix = index([s.notes, ...s.own, ...s.others, ...s.people], s.now, s.dates);
  const ownIx = index([s.notes, ...s.own], s.now);
  const flagged: string[] = [];
  const open: OpenCommitment[] = [];
  const notes: string[] = [];
  // Promises first: a bracketed promise is checked as a whole, not word by word.
  let text = body;
  const promises = findCommitments(text);
  const inPromise: [number, number][] = [];
  for (const c of promises) {
    let v = judgeCommitment(c, s);
    // A promise that repeats a date, time, price or length of time only the other side wrote isn't the
    // owner's yet, whatever its other words match. Bake-off round 2: "We'll have it all done by Friday
    // 20 November" read as the owner's (an older email of theirs says "November") though only the
    // client wrote the 20th and the notes say "can't promise the 20th". One nobody wrote is left to the
    // fact check below (a placeholder in the owner's own promise).
    if (v === "own" && extractClaims(c.text, s.now, { names: false }).some((k) => supported(k, ix) && !supported(k, ownIx))) v = "open";
    if (v === "own") continue;
    if (v === "open") open.push({ text: c.text });
    else flagged.push(c.text);
    inPromise.push([c.start, c.end]);
  }
  const claims = extractClaims(text, s.now).filter((c) => !supported(c, ix));
  // Facts inside a promise that will be bracketed (or may be) are left to that promise's note.
  const replaced = claims.filter((c) => !inPromise.some(([a, b]) => c.start >= a && c.end <= b));
  for (const c of [...replaced].sort((a, b) => b.start - a.start)) text = `${text.slice(0, c.start)}${PLACEHOLDER[c.kind]}${text.slice(c.end)}`;
  for (const p of flagged) text = bracket(text, p);
  if (replaced.length) {
    notes.push(placeholderNote(replaced));
  }
  for (const p of flagged.slice(0, 2)) notes.push(promiseNote(p));
  if (flagged.length > 2) notes.push(`${flagged.length - 2} more promises in brackets to check.`);
  return { body: text, unsure: notes, open, replaced, flagged };
}

// The model pass answered (lib/skills/factcheck.ts): a promise it says is the owner's stays as
// written; the rest, and any it didn't answer, are bracketed. With no model, every one is.
export function settleOpen(body: string, unsure: string[], open: OpenCommitment[], ownerMade: (text: string) => boolean | undefined, s?: FactSources): { body: string; unsure: string[] } {
  let text = body;
  const notes = [...unsure];
  const bracketed: string[] = [];
  for (const o of open) {
    if (ownerMade(o.text) === true) {
      // Its facts still need their own support.
      if (s) {
        const ix = index([s.notes, ...s.own, ...s.others, ...s.people], s.now, s.dates);
        const bad = extractClaims(o.text, s.now).filter((c) => !supported(c, ix));
        if (bad.length) {
          let fixed = o.text;
          for (const c of [...bad].sort((a, b) => b.start - a.start)) fixed = `${fixed.slice(0, c.start)}${PLACEHOLDER[c.kind]}${fixed.slice(c.end)}`;
          const i = text.indexOf(o.text);
          if (i >= 0) text = `${text.slice(0, i)}${fixed}${text.slice(i + o.text.length)}`;
          notes.push(placeholderNote(bad));
        }
      }
      continue;
    }
    text = bracket(text, o.text);
    bracketed.push(o.text);
  }
  for (const p of bracketed.slice(0, 2)) notes.push(promiseNote(p));
  if (bracketed.length > 2) notes.push(`${bracketed.length - 2} more promises in brackets to check.`);
  return { body: text, unsure: notes };
}
