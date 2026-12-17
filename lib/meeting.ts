// Create a Meeting (B): what the meeting sheet is pre-filled with from the conversation. Pure and
// shared by the web client, the server and the tests: the guests, the time someone proposed in the
// latest emails ("next Wednesday at 1:00 pm", "Nov 4 at 1pm", "tomorrow 10:30am ET"), a place if
// one is named, and the next free slot when no time is found.

import type { Person } from "./types.ts";
import { wallIn, zoned } from "./remind.ts";

export type Video = "none" | "meet" | "zoom";

export type TimeGuess = {
  date: string; // YYYY-MM-DD
  time: string | null; // HH:MM (24 h); null when only a day was named
  end: string | null; // HH:MM when the email gave a range ("1-2pm")
  timezone: string | null; // IANA zone when the email named one ("ET")
  phrase: string; // the words it was read from, as written
};

export type PlaceGuess = { location: string; inPerson: boolean; video: Video | null };

export type MeetingPrefill = {
  title: string;
  guests: Person[];
  when: TimeGuess | null; // null: nothing proposed, use the next free slot
  place: PlaceGuess;
  video: Video;
};

type MessageLike = { from: Person; to: Person[]; cc: Person[]; date: number; text: string; fromMe?: boolean };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const hm = (h: number, mi: number) => `${pad(h)}:${pad(mi)}`;

// ---------- guests ----------

// Everyone on the conversation (From, To and Cc of every message) except the owner's own inboxes, once
// each, keeping a name when any message had one.
export function threadGuests(messages: Pick<MessageLike, "from" | "to" | "cc">[], mine: Set<string>): Person[] {
  const seen = new Map<string, Person>();
  for (const m of messages)
    for (const p of [m.from, ...m.to, ...m.cc]) {
      const email = p?.email?.trim().toLowerCase();
      if (!email || mine.has(email)) continue;
      const had = seen.get(email);
      if (!had || (!had.name && p.name)) seen.set(email, { name: p.name || "", email });
    }
  return [...seen.values()];
}

export const meetingTitle = (subject: string) => subject.replace(/^((re|fwd?|fw|aw)\s*:\s*)+/i, "").trim() || "Meeting";

// ---------- the email's own words, without what it quotes ----------

// The new part of a reply: stops at "On … wrote:", Outlook's "From: … Sent:" block or a
// "-----Original Message-----" line, and drops "> quoted" lines.
export function ownText(text: string): string {
  const lines = (text || "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l)) continue;
    if (/^\s*-{2,}\s*(original message|forwarded message)\s*-{2,}/i.test(l)) break;
    if (/^\s*On\s.{4,200}\bwrote:\s*$/i.test(l) || (/^\s*On\s/i.test(l) && /\bwrote:\s*$/i.test(`${l} ${lines[i + 1] || ""}`))) break;
    if (/^\s*From:\s.+/i.test(l) && /^\s*(Sent|Date):\s/i.test(lines[i + 1] || "")) break;
    out.push(l);
  }
  return out.join("\n");
}

// ---------- time zones named in an email ----------

const ZONES: Record<string, string> = {
  et: "America/New_York",
  est: "America/New_York",
  edt: "America/New_York",
  eastern: "America/New_York",
  ct: "America/Chicago",
  cst: "America/Chicago",
  cdt: "America/Chicago",
  central: "America/Chicago",
  mt: "America/Denver",
  mst: "America/Denver",
  mdt: "America/Denver",
  mountain: "America/Denver",
  pt: "America/Los_Angeles",
  pst: "America/Los_Angeles",
  pdt: "America/Los_Angeles",
  pacific: "America/Los_Angeles",
  akst: "America/Anchorage",
  hst: "Pacific/Honolulu",
  gmt: "Europe/London",
  bst: "Europe/London",
  uk: "Europe/London",
  utc: "UTC",
  cet: "Europe/Paris",
  cest: "Europe/Paris",
  ist: "Asia/Kolkata",
  aest: "Australia/Sydney",
};

// ---------- dates and times in free text ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY_FULL = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const DAY_SHORT = "(sun|mon|tues?|wed|thur?s?|fri|sat)\\.?";

type Wall = { y: number; m: number; d: number; wd: number };
type DateHit = { start: number; end: number; kind: "explicit" | "weekday" | "relative"; resolve: (sent: Wall) => Wall | null };
type TimeHit = { start: number; end: number; h: number; mi: number; endH?: number; endMi?: number; zone?: string; meridiem: boolean };

const shiftDays = (w: Wall, n: number): Wall => {
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
};
const dayOf = (y: number, m: number, d: number): Wall | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return { y, m, d, wd: t.getUTCDay() };
};
const before = (a: Wall, b: Wall) => Date.UTC(a.y, a.m - 1, a.d) < Date.UTC(b.y, b.m - 1, b.d);
const monthIndex = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const weekdayIndex = (s: string) => WEEKDAYS.indexOf(s.slice(0, 3).toLowerCase());

// A month and day with no year: this year, or next year when that day has already gone by
// (more than two months ago: "Jan 5" in a December email; "Oct 2" in an October one is just past).
function yearFor(sent: Wall, m: number, d: number, y?: number): Wall | null {
  if (y) return dayOf(y < 100 ? 2000 + y : y, m, d);
  const w = dayOf(sent.y, m, d);
  if (!w) return null;
  return before(w, shiftDays(sent, -60)) ? dayOf(sent.y + 1, m, d) : w;
}

function dateHits(text: string): DateHit[] {
  const hits: DateHit[] = [];
  const add = (re: RegExp, kind: DateHit["kind"], make: (m: RegExpExecArray) => DateHit["resolve"] | null) => {
    for (const m of text.matchAll(re)) {
      const r = make(m as RegExpExecArray);
      if (r) hits.push({ start: m.index!, end: m.index! + m[0].length, kind, resolve: r });
    }
  };
  // "November 4th", "Nov. 4, 2026", "Wednesday, Nov 4"
  add(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi"), "explicit", (m) => {
    const mo = monthIndex(m[1]);
    const d = +m[2];
    if (m[1].toLowerCase() === "may" && !/^\s*may\s+\d/i.test(m[0])) return null;
    return d >= 1 && d <= 31 ? (s) => yearFor(s, mo, d, m[3] ? +m[3] : undefined) : null;
  });
  // "4th of November", "4 Nov"
  add(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?:,?\\s+(\\d{4}))?\\b`, "gi"), "explicit", (m) => {
    const d = +m[1];
    const mo = monthIndex(m[2]);
    return d >= 1 && d <= 31 ? (s) => yearFor(s, mo, d, m[3] ? +m[3] : undefined) : null;
  });
  // "11/4", "11/4/26" (US order). Not part of a longer number, a fraction in a URL, or a version.
  add(/(?<![\d/.:-])(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?![\d/])/g, "explicit", (m) => {
    const mo = +m[1];
    const d = +m[2];
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? (s) => yearFor(s, mo, d, m[3] ? +m[3] : undefined) : null;
  });
  // "the 4th"
  add(/\bthe\s+(\d{1,2})(st|nd|rd|th)\b/gi, "explicit", (m) => {
    const d = +m[1];
    if (d < 1 || d > 31) return null;
    return (s) => {
      const here = dayOf(s.y, s.m, d);
      if (here && !before(here, s)) return here;
      const next = shiftDays(dayOf(s.y, s.m, 1)!, 32);
      return dayOf(next.y, next.m, d);
    };
  });
  // "next Wednesday", "this Friday", "Tuesday", "Tue at 2"
  const weekday = (m: RegExpExecArray, dayWord: string) => {
    const want = weekdayIndex(dayWord);
    const which = (m[1] || "").toLowerCase().trim();
    return (s: Wall) => {
      if (which === "next") {
        // The weekday in the week after this one (weeks start Monday): sent Wed Oct 28,
        // "next Wednesday" is Nov 4; sent Fri Oct 30, "next Wednesday" is also Nov 4.
        const monday = shiftDays(s, -((s.wd + 6) % 7));
        return shiftDays(monday, 7 + ((want + 6) % 7));
      }
      let n = (want - s.wd + 7) % 7;
      if (n === 0 && which !== "this") n = 7;
      return shiftDays(s, n);
    };
  };
  add(new RegExp(`\\b(next\\s+|this\\s+|coming\\s+|on\\s+)?${DAY_FULL}\\b`, "gi"), "weekday", (m) => weekday(m, m[2]));
  // Short names only where they read as a day ("Tue at 2", "next Thu", "Fri 11/6"), not "sat" or "wed" as words.
  add(new RegExp(`\\b(next\\s+|this\\s+)?${DAY_SHORT}(?=\\s*(?:,\\s*)?(?:at\\s+)?\\d|\\s*(?:morning|afternoon|evening))`, "gi"), "weekday", (m) =>
    /^(sun|sat|wed|mon)$/i.test(m[2]) && !m[1] && !/^\s*\d/.test(text.slice(m.index! + m[0].length)) ? null : weekday(m, m[2]),
  );
  add(new RegExp(`\\b(next\\s+|this\\s+)${DAY_SHORT}\\b`, "gi"), "weekday", (m) => weekday(m, m[2]));
  add(/\b(today|tonight|this\s+(?:morning|afternoon|evening))\b/gi, "relative", () => (s) => s);
  add(/\b(tomorrow|tmrw|tmr)\b/gi, "relative", () => (s) => shiftDays(s, 1));
  // Several patterns can match the same words ("next Wednesday" and "Wednesday"): keep the longest.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  return hits.filter((h, i) => !hits.some((o, j) => j !== i && o.start <= h.start && o.end >= h.end && (o.end - o.start > h.end - h.start || j < i)));
}

const ZONE_RE = `(?:\\s*\\(?\\s*(${Object.keys(ZONES).join("|")})\\b\\.?\\)?(?:\\s+time)?)?`;
const TIME_PART = `(\\d{1,2})(?:[:.](\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?|am|pm|a|p)?`;

function to24(h: number, meridiem: string | undefined): number | null {
  const ap = (meridiem || "").replace(/\./g, "").toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    return ap.startsWith("p") ? (h % 12) + 12 : h % 12;
  }
  if (h > 23) return null;
  if (h === 0 || h >= 13) return h;
  // No am/pm: working hours. 7-11 is morning, 12-6 afternoon ("Tuesday at 2" is 2 PM).
  return h >= 7 && h <= 12 ? h : h + 12;
}

function timeHits(text: string): TimeHit[] {
  const hits: TimeHit[] = [];
  const taken = (s: number, e: number) => hits.some((h) => s < h.end && e > h.start);
  // Ranges first: "1-2pm", "1:00 – 2:00 PM", "10 to 11am ET"
  const range = new RegExp(`(?<![\\d.:/$])${TIME_PART}\\s*(?:-|–|—|to|until|till)\\s*${TIME_PART}(?![\\d%])${ZONE_RE}`, "gi");
  for (const m of text.matchAll(range)) {
    const ap1 = m[3];
    const ap2 = m[6];
    if (!ap1 && !ap2 && !m[2] && !m[5]) continue; // "2-3" alone is not a time
    const endH = to24(+m[4], ap2);
    // "11-12pm": the start takes the end's half of the day unless that puts it after the end.
    let h = to24(+m[1], ap1 || ap2);
    if (!ap1 && ap2 && h !== null && endH !== null && h > endH) h = to24(+m[1], ap2.toLowerCase().startsWith("p") ? "am" : "pm");
    if (h === null || endH === null) continue;
    hits.push({ start: m.index!, end: m.index! + m[0].length, h, mi: +(m[2] || 0), endH, endMi: +(m[5] || 0), zone: m[7]?.toLowerCase(), meridiem: true });
  }
  // "1:00 pm", "1pm", "2p", "10:30am ET", "13:00"
  const one = new RegExp(`(?<![\\d.:/$#-])(\\d{1,2})(?:([:.])(\\d{2}))?(?:\\s*(a\\.m\\.|p\\.m\\.|am|pm)\\b|([ap])\\b)?(?![\\d%:/])(?!\\s*(?:%|percent|min|mins|minutes|hours?|hrs?|days?|weeks?|people|years?)\\b)${ZONE_RE}`, "gi");
  for (const m of text.matchAll(one)) {
    const s = m.index!;
    const e = s + m[0].length;
    if (taken(s, e)) continue;
    const ap = m[4] || m[5];
    if (!ap && m[2] !== ":") continue; // plain numbers are handled by "at 2" below; "843.555" is a phone number
    const h = to24(+m[1], ap);
    const mi = +(m[3] || 0);
    if (h === null || mi > 59) continue;
    hits.push({ start: s, end: e, h, mi, zone: m[6]?.toLowerCase(), meridiem: !!ap });
  }
  // "at 2", "around 3": a bare hour right after at / around / by
  for (const m of text.matchAll(new RegExp(`\\b(?:at|around|by|@)\\s+(\\d{1,2})(?![\\d:.,/%]|\\s*(?:-|to)\\s*\\d|(?:st|nd|rd|th)\\b|\\s+(?:people|min|minutes|hours|days|of)\\b)${ZONE_RE}`, "gi"))) {
    const s = m.index!;
    const e = s + m[0].length;
    if (taken(s, e)) continue;
    const n = +m[1];
    if (n < 1 || n > 12) continue;
    hits.push({ start: s, end: e, h: to24(n, undefined)!, mi: 0, zone: m[2]?.toLowerCase(), meridiem: false });
  }
  for (const m of text.matchAll(/\b(noon|midday)\b/gi)) if (!taken(m.index!, m.index! + m[0].length)) hits.push({ start: m.index!, end: m.index! + m[0].length, h: 12, mi: 0, meridiem: true });
  return hits.sort((a, b) => a.start - b.start);
}

// The proposed meeting time in one email, read relative to when it was sent (`sentAt`, seen in
// `tz`). Prefers a day and a time named together; then a day alone; then "at 2pm" alone. Days
// already past when the email was sent are ignored.
export function findMeetingTime(raw: string, sentAt: number, tz: string): TimeGuess | null {
  const text = ownText(raw);
  const sentW = wallIn(sentAt, tz);
  const sent: Wall = { y: sentW.y, m: sentW.m, d: sentW.d, wd: sentW.wd };
  const dates = dateHits(text);
  const times = timeHits(text);
  const used = new Set<DateHit>();
  const sentence = (a: number, b: number) => !/[!?\n]|\.\s/.test(text.slice(Math.min(a, b), Math.max(a, b)).replace(/\b(?:[ap]\.m|[a-z]{3,9}|\d{1,2})\.\s/gi, "x "));

  const full: (TimeGuess & { at: number })[] = [];
  for (const t of times) {
    // The nearest day named in the same sentence, preferring "Wednesday, Nov 4" (explicit) when
    // both sit together.
    const near = dates
      .map((d) => ({ d, gap: d.end <= t.start ? t.start - d.end : d.start >= t.end ? d.start - t.end : 0 }))
      .filter((x) => x.gap <= 40 && sentence(x.d.start, t.start))
      .sort((a, b) => a.gap - b.gap || (a.d.kind === "explicit" ? -1 : 0) - (b.d.kind === "explicit" ? -1 : 0));
    let day: Wall | null = null;
    let from = t.start;
    let to = t.end;
    if (near.length) {
      const pick = near[0];
      const partner = near.find((x) => x !== pick && x.d.kind === "explicit" && Math.abs(x.d.start - pick.d.end) <= 4);
      const chosen = pick.d.kind !== "explicit" && partner ? partner.d : pick.d;
      day = chosen.resolve(sent);
      for (const x of [pick, partner].filter(Boolean)) {
        used.add(x!.d);
        from = Math.min(from, x!.d.start);
        to = Math.max(to, x!.d.end);
      }
    } else if (t.meridiem || /^\s*(?:at|around|by)\b/i.test(text.slice(t.start, t.end))) {
      // A time alone: later the same day, else the next day.
      const startMs = zoned(sent.y, sent.m, sent.d, t.h, t.mi, tz);
      day = startMs > sentAt + 30 * 60_000 ? sent : shiftDays(sent, 1);
    }
    if (!day || before(day, sent)) continue;
    const zone = t.zone ? ZONES[t.zone] || null : null;
    full.push({
      at: near.length ? 0 : 1,
      date: ymd(day.y, day.m, day.d),
      time: hm(t.h, t.mi),
      end: t.endH !== undefined ? hm(t.endH, t.endMi || 0) : null,
      timezone: zone,
      phrase: text.slice(from, to).replace(/\s+/g, " ").replace(/^(?:on|at)\s+/i, "").trim(),
    });
  }
  full.sort((a, b) => a.at - b.at);
  if (full.length) {
    const { at: _at, ...best } = full[0];
    return best;
  }
  for (const d of dates) {
    if (used.has(d) || d.kind === "relative") continue; // "thanks for your time today" is not a proposal
    const day = d.resolve(sent);
    if (!day || before(day, sent)) continue;
    return { date: ymd(day.y, day.m, day.d), time: null, end: null, timezone: null, phrase: text.slice(d.start, d.end).replace(/^(?:on)\s+/i, "").trim() };
  }
  return null;
}

// ---------- the place ----------

const STREET = `(?:${"street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|lane|ln|way|court|ct|place|pl|parkway|pkwy|highway|hwy|circle|cir|square|sq|terrace|ter|trail|trl|pike|plaza"
  .split("|")
  .map((w) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`)
  .join("|")})`;
const ADDRESS = new RegExp(
  `\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z0-9][\\w'.-]*\\s+){0,4}?${STREET}\\b\\.?(?:,?\\s+(?:[Ss]uite|[Ss]te|[Uu]nit|#|[Aa]pt)\\.?\\s*[\\w-]+)?(?:,?\\s+(?:[A-Z][\\w.'-]*\\s?){1,3},?\\s+[A-Z]{2}(?:\\s+\\d{5}(?:-\\d{4})?)?)?`,
);
const IN_PERSON = /\b(in[\s-]person|meet (?:you |up |back )?(?:at|in)\b|(?:at|to|by) (?:the|our|your|my|his|her|their) (?:office|place|shop|house|home|site|store|warehouse|showroom|studio|plant|yard)|stop by|come by|swing by|drop by|on[\s-]?site|lunch|coffee|dinner|breakfast|drinks)\b/i;
const VIRTUAL = /\b(zoom|google meet|gmeet|meet\.google|teams|webex|video call|phone call|call you|give you a call|hop on a call|jump on a call|dial)\b/i;

// Where to meet, from one email: an address it gives (the sender's signature counts when they say
// "at the office"), or the place after "meet at" / "lunch at"; and whether it's in person or which
// video tool it names.
export function findPlace(raw: string): PlaceGuess {
  const text = ownText(raw);
  const video: Video | null = /\bzoom\b/i.test(text) ? "zoom" : /google meet|\bgmeet\b|meet\.google/i.test(text) ? "meet" : null;
  const inPerson = IN_PERSON.test(text) && !(VIRTUAL.test(text) && !/in[\s-]person/i.test(text));
  let location = "";
  const named = text.match(/\b(?:meet(?: you| up)?|lunch|coffee|dinner|breakfast|drinks)\s+(?:at|in)\s+((?:the\s+)?[A-Z][\w'&.-]*(?:\s+(?:[A-Z][\w'&.-]*|on|of|at|&|the)){0,5})/);
  const address = text.match(ADDRESS)?.[0].replace(/\s+/g, " ").replace(/[,.]\s*$/, "").trim();
  if (named && !/^(?:the\s+)?(?:office|place|shop|house|home)$/i.test(named[1].trim()) && !dateHits(named[1]).length) location = named[1].trim().replace(/\s+(?:on|of|at|&|the)$/i, "");
  else if (inPerson && address) location = address;
  else if (address && /\b(?:address is|located at|meet (?:you )?at|see you at)\b/i.test(text)) location = address;
  return { location, inPerson, video };
}

// ---------- the whole conversation ----------

// What the meeting sheet starts with: the newest emails are read first (up to four back) and the
// first one that proposes a time wins; the place comes from the same email, else the newest.
export function meetingPrefill(subject: string, messages: MessageLike[], mine: Set<string>, tz: string): MeetingPrefill {
  const newest = [...messages].sort((a, b) => b.date - a.date).slice(0, 4);
  let when: TimeGuess | null = null;
  let from: MessageLike | undefined;
  for (const m of newest) {
    when = findMeetingTime(m.text, m.date, tz);
    if (when) {
      from = m;
      break;
    }
  }
  let place = findPlace(from?.text || newest[0]?.text || "");
  if (!place.location && !place.video && from && newest[0] && from !== newest[0]) place = findPlace(newest[0].text);
  const video: Video = place.video || (place.inPerson ? "none" : "zoom");
  return { title: meetingTitle(subject), guests: threadGuests(messages, mine), when, place, video };
}

// ---------- free time ----------

export type Busy = { start: number; end: number };

// The first open slot of `minutes` on a weekday between 9 and 5 in `tz`, starting at least an hour
// from now on a half hour, that overlaps nothing in `busy`. Looks two weeks ahead.
export function nextFreeSlot(busy: Busy[], now: number, minutes: number, tz: string, dayStart = 9, dayEnd = 17): { date: string; time: string } {
  const step = 30 * 60_000;
  let t = Math.ceil((now + 60 * 60_000) / step) * step;
  const limit = now + 14 * 86_400_000;
  while (t < limit) {
    const w = wallIn(t, tz);
    const weekend = w.wd === 0 || w.wd === 6;
    const mins = w.h * 60 + w.mi;
    if (!weekend && mins >= dayStart * 60 && mins + minutes <= dayEnd * 60) {
      const end = t + minutes * 60_000;
      if (!busy.some((b) => b.start < end && b.end > t)) return { date: ymd(w.y, w.m, w.d), time: hm(w.h, w.mi) };
    }
    t += step;
  }
  const w = wallIn(Math.ceil((now + 86_400_000) / step) * step, tz);
  return { date: ymd(w.y, w.m, w.d), time: "10:00" };
}

// Wall-clock arithmetic: the date and time `minutes` after `date` `time`.
export function addMinutes(date: string, time: string, minutes: number): { date: string; time: string } {
  const d = new Date(`${date}T${time}:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

export function minutesBetween(date: string, start: string, endDate: string, end: string): number {
  return Math.round((Date.parse(`${endDate}T${end}:00Z`) - Date.parse(`${date}T${start}:00Z`)) / 60_000);
}

// "Wed, Nov 4 · 1:00 – 1:30 PM"
export function whenLabel(date: string, start: string, end: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  const t = (s: string) => {
    const [h, mi] = s.split(":").map(Number);
    return { text: `${h % 12 || 12}:${pad(mi)}`, pm: h >= 12 };
  };
  const a = t(start);
  const b = t(end);
  return `${day} · ${a.text}${a.pm === b.pm ? "" : a.pm ? " PM" : " AM"} – ${b.text} ${b.pm ? "PM" : "AM"}`;
}

// Google Calendar's conferencing request for a new Google Meet link (needs conferenceDataVersion=1).
export function meetConferenceData(requestId: string) {
  return { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } };
}
