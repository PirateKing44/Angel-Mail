// Reminders (docs/SPEC.md "Reminders"): pure timing, the "Remind me"
// presets and typed times, whether an email asks for an answer, and whether someone has replied.
// No imports, so the browser (composer, H panel) and the server (send, cron) share it.

export type RemindCondition = "no_reply" | "always"; // remind only if no one replied / remind regardless
export type AutoRemind = "follow_up" | "external" | "none";
export type FollowUpsTo = "folder" | "inbox"; // where "if no reply" reminders come back

export type ReminderSettings = {
  days: number; // default reminder: in N days…
  hour: number; // …at hour:minute, in the writer's time zone
  minute: number;
  condition: RemindCondition;
  auto: AutoRemind; // which sent emails get the default reminder by themselves
  weekdaysOnly: boolean; // "N days" counts Monday to Friday only
  tz: string; // IANA time zone the times above are in
  followUps: FollowUpsTo; // "if no reply" reminders return to the Follow up folder (default) or the Inbox
};

// The defaults: 2 days at 8:00 AM if no reply, on messages that need a
// follow-up, weekdays only.
export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  days: 2,
  hour: 8,
  minute: 0,
  condition: "no_reply",
  auto: "follow_up",
  weekdaysOnly: true,
  tz: "America/New_York",
  followUps: "folder",
};

export function cleanSettings(v: unknown): ReminderSettings {
  const s = (v || {}) as Partial<ReminderSettings>;
  const d = DEFAULT_REMINDER_SETTINGS;
  const int = (x: unknown, lo: number, hi: number, dflt: number) => (Number.isInteger(Number(x)) && Number(x) >= lo && Number(x) <= hi ? Number(x) : dflt);
  return {
    days: int(s.days, 1, 60, d.days),
    hour: int(s.hour, 0, 23, d.hour),
    minute: int(s.minute, 0, 59, d.minute),
    condition: s.condition === "always" ? "always" : "no_reply",
    auto: s.auto === "external" || s.auto === "none" ? s.auto : "follow_up",
    weekdaysOnly: s.weekdaysOnly !== false,
    tz: validZone(s.tz) ? String(s.tz) : d.tz,
    followUps: s.followUps === "inbox" ? "inbox" : "folder",
  };
}

export function validZone(tz: unknown): boolean {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// What the composer and the H panel send: a time (null = someday), or "don't remind me".
export type RemindChoice = { at: number | null; condition: RemindCondition } | { off: true };

export function cleanChoice(v: unknown): RemindChoice | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  if (c.off === true) return { off: true };
  const at = c.at === null ? null : Number(c.at);
  if (at !== null && !(at > 0)) return undefined;
  return { at, condition: c.condition === "always" ? "always" : "no_reply" };
}

// ---------- wall-clock time in a time zone (no libraries) ----------

type Wall = { y: number; m: number; d: number; h: number; mi: number; wd: number }; // m 1-12, wd 0=Sun

const DAY = 86_400_000;
const fmtCache = new Map<string, Intl.DateTimeFormat>();

export function wallIn(ms: number, tz: string): Wall {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, wd };
}

// The instant a wall-clock time happens in `tz` (the later one when clocks go back; skipped
// times in spring move forward an hour).
export function zoned(y: number, m: number, d: number, h: number, mi: number, tz: string): number {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const w = wallIn(t, tz);
    const diff = want - Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
    if (!diff) break;
    t += diff;
  }
  return t;
}

// A calendar day `n` days after the wall date (handles month ends via Date.UTC).
function shift(w: Wall, n: number): Wall {
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + n));
  return { ...w, y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

function addWeekdays(w: Wall, n: number): Wall {
  let out = w;
  let left = n;
  while (left > 0) {
    out = shift(out, 1);
    if (out.wd !== 0 && out.wd !== 6) left--;
  }
  return out;
}

const at = (w: Wall, h: number, mi: number, tz: string) => zoned(w.y, w.m, w.d, h, mi, tz);

// The default reminder for an email sent at `now`: "in 2 days at 8:00 AM", counting weekdays only
// when that setting is on (2 days from Friday → Tuesday).
export function defaultRemindAt(now: number, s: ReminderSettings): number {
  const w = wallIn(now, s.tz);
  const day = s.weekdaysOnly ? addWeekdays(w, s.days) : shift(w, s.days);
  return at(day, s.hour, s.minute, s.tz);
}

// ---------- the H panel ----------

export type WhenOption = { key: string; label: string; at: number | null };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

// The presets, e.g. on Fri Oct 16: tomorrow SAT 8:00 AM, next week MON 8:00 AM, this weekend
// SAT 8:00 AM, someday ¯\_(ツ)_/¯.
export function presets(now: number, s: ReminderSettings): WhenOption[] {
  const w = wallIn(now, s.tz);
  const nextMonday = shift(w, ((8 - w.wd) % 7) || 7);
  const weekend = w.wd === 6 ? shift(w, 1) : shift(w, (6 - w.wd + 7) % 7 || 7);
  return [
    { key: "tomorrow", label: "tomorrow", at: at(shift(w, 1), s.hour, s.minute, s.tz) },
    { key: "next week", label: "next week", at: at(nextMonday, s.hour, s.minute, s.tz) },
    { key: "this weekend", label: "this weekend", at: at(weekend, s.hour, s.minute, s.tz) },
    { key: "someday", label: "someday", at: null },
  ];
}

// The longer list (the one the iPhone app shows), used by the panel on
// every screen: tomorrow, later today, in 2 weekdays, next week, this weekend, in 2 weeks, someday.
// "later today" is three hours on, on the hour, while that is still today.
export function fullPresets(now: number, s: ReminderSettings): WhenOption[] {
  const [tomorrow, nextWeek, weekend, someday] = presets(now, s);
  const w = wallIn(now, s.tz);
  const out: WhenOption[] = [tomorrow];
  const lw = wallIn(now + 3 * 3_600_000, s.tz);
  if (lw.y === w.y && lw.m === w.m && lw.d === w.d) out.push({ key: "later today", label: "later today", at: zoned(lw.y, lw.m, lw.d, lw.h, 0, s.tz) });
  out.push({ key: "default", label: `in ${s.days} ${s.weekdaysOnly ? "weekday" : "day"}${s.days === 1 ? "" : "s"}`, at: defaultRemindAt(now, s) });
  out.push(nextWeek, weekend, { key: "in 2 weeks", label: "in 2 weeks", at: at(shift(w, 14), s.hour, s.minute, s.tz) }, someday);
  return out;
}

const TIME = /(?:^|\s)(?:at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)\b|(\d{1,2}):(\d{2})\b|(noon|midnight)\b)/;

function takeTime(text: string): { rest: string; h: number; mi: number } | null {
  const m = text.match(TIME);
  if (!m) return null;
  let h: number;
  let mi = 0;
  if (m[6]) h = m[6] === "noon" ? 12 : 0;
  else if (m[3]) {
    h = Number(m[1]);
    mi = Number(m[2] || 0);
    if (h < 1 || h > 12 || mi > 59) return null;
    const pm = m[3].startsWith("p");
    h = (h % 12) + (pm ? 12 : 0);
  } else {
    h = Number(m[4]);
    mi = Number(m[5]);
    if (h > 23 || mi > 59) return null;
  }
  return { rest: (text.slice(0, m.index) + " " + text.slice((m.index || 0) + m[0].length)).replace(/\s+/g, " ").trim(), h, mi };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Free text in the H panel ("Try: 8 am, 3 days, aug 7"). Days and dates land on the default time
// unless a time is given; "3 days" counts weekdays when that setting is on
// ("in 3 weekdays"). Returns null when the text isn't a time.
export function parseWhen(input: string, now: number, s: ReminderSettings): WhenOption | null {
  let text = input.toLowerCase().replace(/[,.]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (text === "someday") return { key: "someday", label: "someday", at: null };
  const w = wallIn(now, s.tz);

  // Relative amounts: "3 days", "in 2 weeks", "45 min", "2h".
  const rel = text.match(/^(?:in\s+)?(\d{1,3}|a|an|one)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weekdays?|weeks?|w|months?|mo)(?:\s+(.*))?$/);
  if (rel) {
    const n = /^\d/.test(rel[1]) ? Number(rel[1]) : 1;
    const unit = rel[2];
    const tail = rel[3] ? takeTime(rel[3]) : null;
    if (rel[3] && (!tail || tail.rest)) return null;
    if (/^(minutes?|mins?|m)$/.test(unit)) return n > 0 ? { key: text, label: `in ${plural(n, "minute")}`, at: now + n * 60_000 } : null;
    if (/^(hours?|hrs?|h)$/.test(unit)) return n > 0 ? { key: text, label: `in ${plural(n, "hour")}`, at: now + n * 3_600_000 } : null;
    const h = tail ? tail.h : s.hour;
    const mi = tail ? tail.mi : s.minute;
    if (/^(days?|d|weekdays?)$/.test(unit)) {
      const weekdays = s.weekdaysOnly || unit.startsWith("weekday");
      const day = weekdays ? addWeekdays(w, n) : shift(w, n);
      return { key: text, label: `in ${plural(n, weekdays ? "weekday" : "day")}`, at: at(day, h, mi, s.tz) };
    }
    if (/^(weeks?|w)$/.test(unit)) return { key: text, label: `in ${plural(n, "week")}`, at: at(shift(w, 7 * n), h, mi, s.tz) };
    // Months: the same day n months on (the last day when that month is shorter).
    const target = new Date(Date.UTC(w.y, w.m - 1 + n, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    return { key: text, label: `in ${plural(n, "month")}`, at: zoned(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(w.d, last), h, mi, s.tz) };
  }

  const time = takeTime(text);
  if (time) text = time.rest;
  const h = time ? time.h : s.hour;
  const mi = time ? time.mi : s.minute;
  text = text.replace(/^(on|in)\s+/, "").trim();

  // A time alone: today if still ahead, else tomorrow.
  if (!text || text === "today" || text === "tonight") {
    if (!time) return text === "tonight" ? { key: "tonight", label: "tonight", at: at(w, 20, 0, s.tz) } : null;
    const today = at(w, h, mi, s.tz);
    return today > now ? { key: input, label: "today", at: today } : text ? null : { key: input, label: "tomorrow", at: at(shift(w, 1), h, mi, s.tz) };
  }
  if (text === "tomorrow" || text === "tmrw" || text === "tom") return { key: input, label: "tomorrow", at: at(shift(w, 1), h, mi, s.tz) };
  if (text === "next week") return { key: input, label: "next week", at: at(shift(w, ((8 - w.wd) % 7) || 7), h, mi, s.tz) };
  if (text === "this weekend" || text === "weekend") {
    const day = w.wd === 6 ? shift(w, 1) : shift(w, (6 - w.wd + 7) % 7 || 7);
    return { key: input, label: "this weekend", at: at(day, h, mi, s.tz) };
  }
  if (text === "next month") return parseWhen(`1 month${time ? ` ${time.h}:${String(time.mi).padStart(2, "0")}` : ""}`, now, s);

  // A weekday: the next one after today ("next friday" the same).
  const wd = text.replace(/^next\s+/, "");
  const di = WEEKDAYS.findIndex((d) => d === wd || d.slice(0, 3) === wd || (wd.length >= 3 && d.startsWith(wd)));
  if (di >= 0) {
    const ahead = ((di - w.wd + 7) % 7) || 7;
    return { key: input, label: WEEKDAYS[di][0].toUpperCase() + WEEKDAYS[di].slice(1), at: at(shift(w, ahead), h, mi, s.tz) };
  }

  // A date: "aug 7", "7 august", "8/7", "2026-12-01". The next time it comes round.
  let mo = -1;
  let dd = 0;
  let yy = 0;
  const words = text.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/) || text.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
  if (words) {
    const [name, num] = /^\d/.test(words[1]) ? [words[2], words[1]] : [words[1], words[2]];
    mo = MONTHS.findIndex((x) => name.length >= 3 && x.startsWith(name));
    dd = Number(num);
    yy = Number(words[3] || 0);
  } else {
    const num = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/) || null;
    const isoD = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (num) {
      mo = Number(num[1]) - 1;
      dd = Number(num[2]);
      yy = num[3] ? Number(num[3].length === 2 ? `20${num[3]}` : num[3]) : 0;
    } else if (isoD) {
      yy = Number(isoD[1]);
      mo = Number(isoD[2]) - 1;
      dd = Number(isoD[3]);
    }
  }
  if (mo < 0 || mo > 11 || dd < 1 || dd > 31) return null;
  const days = new Date(Date.UTC(yy || w.y, mo + 1, 0)).getUTCDate();
  if (dd > days) return null;
  let year = yy || w.y;
  let t = zoned(year, mo + 1, dd, h, mi, s.tz);
  if (!yy && t <= now) t = zoned(++year, mo + 1, dd, h, mi, s.tz);
  if (t <= now) return null;
  return { key: input, label: `${MONTHS[mo][0].toUpperCase()}${MONTHS[mo].slice(1, 3)} ${dd}`, at: t };
}

// "SAT, 8:00 AM" as the panel shows it; further out than a week it names the date.
export function whenText(ms: number | null, now: number, tz: string): string {
  if (ms === null) return "¯\\_(ツ)_/¯";
  const d = new Date(ms);
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleString("en-US", { timeZone: tz, ...o });
  const day = part({ weekday: "short" });
  const date = ms - now > 6.5 * DAY || ms < now ? `, ${part({ month: "short", day: "numeric" })}` : "";
  return `${day}${date}, ${part({ hour: "numeric", minute: "2-digit" })}`.toUpperCase();
}

// Why one of your own emails is back in the Inbox: its reminder came back and nobody has written
// since. "No reply · sent Oct 20" on the row; without it a returned email looked like Sent mail that
// had landed in the Inbox. Null once someone answers (or for anything else).
export function returnedNote(
  r: { status: string; condition: RemindCondition; since: number } | undefined | null,
  lastFromMe: boolean,
  now: number,
  tz: string,
): string | null {
  if (!r || r.status !== "returned" || !lastFromMe) return null;
  const at = (ms: number, o: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleString("en-US", { timeZone: tz, ...o });
  const sameDay = at(r.since, { dateStyle: "short" }) === at(now, { dateStyle: "short" });
  const sameYear = at(r.since, { year: "numeric" }) === at(now, { year: "numeric" });
  const sent = sameDay
    ? at(r.since, { hour: "numeric", minute: "2-digit" })
    : at(r.since, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  return `${r.condition === "no_reply" ? "No reply" : "Reminder"} · sent ${sent}`;
}

// ---------- the Follow up folder ----------

// Where a reminder goes when it comes back. "If no reply" means the owner is waiting on someone: those
// collect in the Follow up folder (a Gmail label), so the Inbox only holds mail that came in.
// "Regardless" is "bring this back on that day" (H on an incoming email): that returns to the
// Inbox. Settings → Reminders can send follow-ups to the Inbox too.
export type ReturnTo = "followup" | "inbox";

export function returnsTo(r: { condition: RemindCondition }, s: Pick<ReminderSettings, "followUps">): ReturnTo {
  return r.condition === "no_reply" && s.followUps !== "inbox" ? "followup" : "inbox";
}

// "3 days ago", counted in calendar days where the owner is ("yesterday" across midnight).
export function daysAgo(since: number, now: number, tz: string): string {
  const a = wallIn(since, tz);
  const b = wallIn(now, tz);
  const n = Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY);
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
}

// A Follow up row: "Sent Oct 20 · 3 days ago" (the date leaves out the year this year).
export function sentAgo(since: number, now: number, tz: string): string {
  const at = (o: Intl.DateTimeFormatOptions) => new Date(since).toLocaleString("en-US", { timeZone: tz, ...o });
  const sameYear = at({ year: "numeric" }) === new Date(now).toLocaleString("en-US", { timeZone: tz, year: "numeric" });
  return `Sent ${at(sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })} · ${daysAgo(since, now, tz)}`;
}

// Who hasn't answered: the people the reminder was waiting on, else everyone on the conversation
// who isn't the owner. One person by full name; more by first names, "Dana, Marcus and 2 others".
export function waitingOnText(people: { name: string; email: string }[], mine: Set<string>): string {
  const seen = new Set<string>();
  const names: string[] = [];
  const full: string[] = []; // one person: the whole name
  for (const p of people) {
    const e = p.email.toLowerCase();
    if (!e || mine.has(e) || seen.has(e) || isReminderNote(e)) continue;
    seen.add(e);
    const name = p.name && p.name !== "me" ? p.name : e.split("@")[0];
    full.push(name);
    names.push(name.split(/\s+/)[0]);
  }
  if (names.length === 1) return full[0];
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length === 3 ? "" : "s"}`;
}

// The one-time move: is this conversation in the Inbox only because a follow-up reminder brought it
// back? The reminder was "if no reply" and went to the Inbox; nobody else has written since it was
// set; the newest message is the owner's and is not newer than the return (when they wrote again after it
// came back, the Inbox cleanup in Settings → Inbox handles it instead).
export function movesToFollowUp(
  r: { condition: RemindCondition; since: number; returnedAt: number | null; returnedTo?: ReturnTo },
  t: { inInbox: boolean; messages: MessageLite[] },
  mine: Set<string>,
): boolean {
  if (r.condition !== "no_reply" || r.returnedTo === "followup" || !r.returnedAt || !t.inInbox) return false;
  if (replyAfter(t.messages, r.since, mine)) return false;
  const real = t.messages.filter((m) => !isReminderNote(m.from.email));
  const last = real[real.length - 1];
  return !!last && (last.fromMe || mine.has(last.from.email.toLowerCase())) && last.date <= r.returnedAt;
}

// ---------- which emails get an auto reminder ----------

// Phrases that ask for an answer or an action. The question mark is the strongest sign; links and
// quoted text are left out by the caller (only the new text is passed in).
const ASKS = [
  /\blet (me|us) know\b/,
  /\b(can|could|would|will) you\b/,
  /\bare you (able|available|free|open|interested)\b/,
  /\bdo you (have|know|want|think|mind)\b/,
  /\b(please|kindly) (send|share|confirm|review|advise|reply|respond|let|sign|approve|check|forward|provide|update|fill)\b/,
  /\blooking forward to (hearing|your)\b/,
  /\b(hear|get) back\b/,
  /\bget back to (me|us)\b/,
  /\byour (thoughts|availability|feedback|input|approval|answer|reply)\b/,
  /\b(when|what) (works|time works)\b/,
  /\b(any|an) update\b/,
  /\bwaiting (for|on) (your|you)\b/,
  /\bfollow(ing)?[- ]up\b/,
  /\bcircle back\b/,
  /\bthoughts\b/,
  /\brsvp\b/,
  /\bsign[- ]off\b/,
];

export function needsFollowUp(text: string): boolean {
  const t = text
    .replace(/https?:\/\/\S+/g, " ") // a "?" inside a link is not a question
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
  if (!t) return false;
  if (/[a-z0-9)"'”]\s*\?/.test(t)) return true;
  return ASKS.some((re) => re.test(t));
}

// Whether a sent email gets the default reminder by itself (Settings → Reminders → Auto Reminders).
export function wantsAutoReminder(s: ReminderSettings, text: string, recipients: { email: string }[], mine: Set<string>, myDomain = ""): boolean {
  if (s.auto === "none") return false;
  const others = recipients.filter((p) => !mine.has(p.email.toLowerCase()));
  if (!others.length) return false; // a note to yourself never needs a follow-up
  if (s.auto === "external") {
    const shared = !myDomain || /^(gmail|googlemail|outlook|hotmail|icloud|me|yahoo|aol)\.com$/.test(myDomain);
    return others.some((p) => shared || p.email.toLowerCase().split("@")[1] !== myDomain);
  }
  return needsFollowUp(text);
}

// ---------- replies ----------

export type MessageLite = { date: number; fromMe: boolean; from: { email: string } };

// Some mail apps file a returned reminder in the Gmail thread as a message of its own ("This is a
// reminder... Do not reply"). It is neither a reply nor someone to answer. Which addresses send
// those is a server setting, `REMINDER_NOTE_SENDERS` (comma-separated); unset, nothing is a note.
// In the browser the setting is absent: the client reads `Message.reminderNote`, which the server sets.
export function reminderNoteSenders(raw = typeof process === "undefined" ? undefined : process.env.REMINDER_NOTE_SENDERS): Set<string> {
  return new Set((raw || "").split(",").map((a) => a.trim().toLowerCase()).filter((a) => a.includes("@")));
}

export function isReminderNote(email: string, senders = reminderNoteSenders()): boolean {
  return senders.size > 0 && senders.has(email.trim().toLowerCase());
}

// The first message someone else wrote after `since` (when the reminder was set or the email
// went out). Anything from one of your own inboxes doesn't count as a reply.
export function replyAfter<T extends MessageLite>(messages: T[], since: number, mine: Set<string>): T | null {
  return messages.find((m) => m.date > since && !m.fromMe && !mine.has(m.from.email.toLowerCase()) && !isReminderNote(m.from.email)) || null;
}

export type DueDecision = "return" | "cancel" | "wait";

// What the scheduled check does with a reminder now.
export function decide(r: { remindAt: number | null; condition: RemindCondition; since: number }, messages: MessageLite[], mine: Set<string>, now: number): DueDecision {
  const replied = !!replyAfter(messages, r.since, mine);
  if (replied && r.condition === "no_reply") return "cancel";
  if (r.remindAt === null || r.remindAt > now) return "wait";
  return "return";
}
