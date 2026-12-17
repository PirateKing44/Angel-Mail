// Send later (roadmap UI.14): an email written now goes out at a day and time the owner picks
// ("tomorrow 8 am", or an exact date and time). Pure, no imports beyond lib/remind.ts and the
// tenancy helper, so the composer (web and Mac app), the server and the tests share it.
//
// How it works: scheduling saves the email as a Gmail draft (so its files live in Gmail, not in the
// upload store that is cleared after a week) and stores one `scheduled_sends` row with the email
// sealed (lib/stored.ts). A task every 5 minutes (lib/schedule.ts `sendlater`, Vercel Cron or the
// built-in runner; also when the Inbox loads) claims what is due with one conditional update (N8) and
// sends it through performSend, the one send path, as the owner. Opening a scheduled email to edit it
// takes it off the schedule first, so it can't go out halfway through an edit; closing it puts it back.

import { parseWhen, wallIn, whenText, zoned, type ReminderSettings } from "./remind.ts";
import { tenantSql } from "./tenancy.ts";

// The earliest and latest a send may be set for. A time that passed by the time the request
// arrives (a slow network) still counts for a minute; it goes out on the next run.
export const MIN_AHEAD_MS = -60_000;
export const MAX_AHEAD_MS = 366 * 86_400_000;
// The presets' time of day: mornings at 8:00, afternoons at 1:00 (the writer's time zone).
export const MORNING = { h: 8, mi: 0 };
export const AFTERNOON = { h: 13, mi: 0 };
// A claimed send that never finished (the function died mid-send) is not tried again: it may have gone
// out. After this long it is marked failed with a note to look in Sent.
export const STUCK_MINUTES = 15;
// Sent and cancelled rows are kept this long (the Scheduled folder's "sent" note), then deleted.
export const KEEP_DAYS = 30;

export type ScheduleStatus = "waiting" | "sending" | "sent" | "failed" | "cancelled";

// What the Scheduled folder and a Drafts row carry about a scheduled email.
export type ScheduledInfo = { id: string; at: number; status: ScheduleStatus; error?: string };

export type SendLaterOption = { key: string; label: string; at: number };

const DAY = 86_400_000;

function nextDay(now: number, tz: string, n: number) {
  const w = wallIn(now, tz);
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

// The quick picks, e.g. on a Tuesday at 9 pm: in 1 hour, tomorrow morning (WED 8:00 AM), tomorrow
// afternoon (WED 1:00 PM), Monday morning. "Later today" (6:00 PM) only while that is still 1 hour
// or more ahead; "this afternoon" only before noon.
export function sendLaterPresets(now: number, tz: string): SendLaterOption[] {
  const w = wallIn(now, tz);
  const out: SendLaterOption[] = [{ key: "hour", label: "In 1 hour", at: Math.ceil((now + 3_600_000) / 60_000) * 60_000 }];
  const afternoon = zoned(w.y, w.m, w.d, AFTERNOON.h, AFTERNOON.mi, tz);
  if (afternoon - now >= 3_600_000 && w.h < 12) out.push({ key: "afternoon", label: "This afternoon", at: afternoon });
  const evening = zoned(w.y, w.m, w.d, 18, 0, tz);
  if (evening - now >= 3_600_000) out.push({ key: "evening", label: "This evening", at: evening });
  const tm = nextDay(now, tz, 1);
  out.push({ key: "tomorrow", label: "Tomorrow morning", at: zoned(tm.y, tm.m, tm.d, MORNING.h, MORNING.mi, tz) });
  out.push({ key: "tomorrow-pm", label: "Tomorrow afternoon", at: zoned(tm.y, tm.m, tm.d, AFTERNOON.h, AFTERNOON.mi, tz) });
  // Monday morning, unless tomorrow already is Monday (then the one after).
  const ahead = ((8 - w.wd) % 7) || 7;
  const mon = nextDay(now, tz, ahead === 1 ? 8 : ahead);
  out.push({ key: "monday", label: "Monday morning", at: zoned(mon.y, mon.m, mon.d, MORNING.h, MORNING.mi, tz) });
  return out;
}

// Typed text in the panel ("tomorrow 8am", "fri 3pm", "dec 1 9:30am", "2 hours"), read with the same
// parser as Remind me, with mornings at 8:00 when no time is given. Null when it isn't a time ahead.
export function parseSendTime(text: string, now: number, tz: string): SendLaterOption | null {
  const settings: ReminderSettings = { days: 2, hour: MORNING.h, minute: MORNING.mi, condition: "no_reply", auto: "none", weekdaysOnly: false, tz, followUps: "folder" };
  const p = parseWhen(text, now, settings);
  if (!p || p.at === null || p.at <= now || p.at - now > MAX_AHEAD_MS) return null;
  return { key: "typed", label: p.label.charAt(0).toUpperCase() + p.label.slice(1), at: p.at };
}

// An exact date and time from the pickers ("2026-11-12" and "08:00", the writer's time zone).
export function pickedTime(date: string, time: string, tz: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [y, m, dd, h, mi] = [+d[1], +d[2], +d[3], +t[1], +t[2]];
  if (m < 1 || m > 12 || dd < 1 || dd > new Date(Date.UTC(y, m, 0)).getUTCDate() || h > 23 || mi > 59) return null;
  return zoned(y, m, dd, h, mi, tz);
}

// The pickers' starting values for a time: "2026-11-12" and "08:00" in `tz`.
export function pickerValues(at: number, tz: string): { date: string; time: string } {
  const w = wallIn(at, tz);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${w.y}-${p(w.m)}-${p(w.d)}`, time: `${p(w.h)}:${p(w.mi)}` };
}

// Why a time can't be used, or null when it can. The server asks the same question.
export function sendTimeProblem(at: unknown, now: number): string | null {
  if (typeof at !== "number" || !Number.isFinite(at)) return "Pick a day and time to send it";
  if (at - now < MIN_AHEAD_MS) return "That time has already passed";
  if (at - now > MAX_AHEAD_MS) return "Pick a time within a year";
  return null;
}

// "Tomorrow, 8:00 AM", "Mon, Nov 16, 8:00 AM", "Today, 6:00 PM": what the toast, the composer's
// banner and the Scheduled folder say.
export function sendTimeText(at: number, now: number, tz: string): string {
  const day = (ms: number) => {
    const w = wallIn(ms, tz);
    return Date.UTC(w.y, w.m - 1, w.d);
  };
  const diff = Math.round((day(at) - day(now)) / DAY);
  const d = new Date(at);
  const clock = d.toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  if (diff === 0) return `Today, ${clock}`;
  if (diff === 1) return `Tomorrow, ${clock}`;
  if (diff > 1 && diff < 7) return `${d.toLocaleString("en-US", { timeZone: tz, weekday: "long" })}, ${clock}`;
  const year = wallIn(at, tz).y !== wallIn(now, tz).y ? { year: "numeric" as const } : {};
  return `${d.toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", ...year })}, ${clock}`;
}

// The short form on a list row ("TUE, 8:00 AM"), as Remind me shows its times.
export const sendTimeShort = (at: number, now: number, tz: string) => whenText(at, now, tz);

// ---------- the table and its statements ----------

// One row per scheduled email: whose, which inbox, the Gmail draft holding it, when, and the email
// itself (sealed: lib/stored.ts `scheduledIn`). `error` is sealed too (it can name a recipient).
export const SCHEDULED_SCHEMA = `
create table if not exists scheduled_sends (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  draft_id text,
  thread_id text,
  send_at timestamptz not null,
  payload jsonb not null,
  status text not null default 'waiting',
  tries integer not null default 0,
  claimed_at timestamptz,
  error text,
  sent_thread_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists scheduled_sends_due on scheduled_sends (status, send_at);
create index if not exists scheduled_sends_owner on scheduled_sends (owner_email, account_email, status);
${tenantSql("scheduled_sends")}`;

// An agent's draft scheduled from Agent drafts (migration 11): the review queue item it settles when it
// goes (lib/queue.ts SCHEDULE_ITEM_SQL). Null for the owner's own emails.
export const REVIEW_COLUMN = `alter table scheduled_sends add column if not exists review_id text;`;

// $1 id, $2 owner, $3 inbox, $4 draft id, $5 thread id, $6 send at (ms), $7 the sealed email, $8 review item or null.
export const INSERT_SQL = `insert into scheduled_sends (id, owner_email, account_email, draft_id, thread_id, send_at, payload, review_id)
values ($1, $2, $3, $4, $5, to_timestamp($6::double precision / 1000), $7::jsonb, $8) returning *`;

// The same draft scheduled again (the iPhone after an edit, a second Send later): the older one stops.
// $1 owner, $2 inbox, $3 draft id, $4 the new row's id.
export const REPLACE_SQL = `update scheduled_sends set status = 'cancelled', updated_at = now()
where owner_email = $1 and account_email = $2 and draft_id = $3 and id <> $4 and status in ('waiting', 'failed')`;

// The claim (N8): what is due, at most $1 rows, for one owner when $2 isn't ''. Only a waiting row
// whose time has come moves to 'sending', once; a second runner gets nothing.
export const CLAIM_DUE_SQL = `update scheduled_sends s set status = 'sending', claimed_at = now(), tries = s.tries + 1, updated_at = now()
where s.id in (
  select id from scheduled_sends where status = 'waiting' and send_at <= now() and ($2::text = '' or owner_email = $2)
  order by send_at limit $1 for update skip locked
) and s.status = 'waiting' and s.send_at <= now()
returning *`;

// The end of a claimed send. $1 id, $2 status ('sent' | 'failed'), $3 sealed error or null, $4 thread.
export const FINISH_SQL = `update scheduled_sends set status = $2, error = $3, sent_thread_id = $4, updated_at = now()
where id = $1 and status = 'sending'`;

// Taking one off the schedule (Cancel, or opening it to edit): only while it hasn't started going.
// $1 owner, $2 id. Returns the row, or nothing when it is already going out or gone.
export const CANCEL_SQL = `update scheduled_sends set status = 'cancelled', updated_at = now()
where owner_email = $1 and id = $2 and status in ('waiting', 'failed') returning *`;

// A send claimed STUCK_MINUTES ago that never finished: not tried again (it may have gone out).
export const STUCK_SQL = `update scheduled_sends set status = 'failed', updated_at = now(), error = $1
where status = 'sending' and claimed_at < now() - interval '${STUCK_MINUTES} minutes' returning id, owner_email, review_id`;

export const PURGE_SQL = `delete from scheduled_sends where status in ('sent', 'cancelled') and updated_at < now() - interval '${KEEP_DAYS} days'`;

// The Scheduled folder: an inbox's emails still to go (and ones that didn't), soonest first.
export const LIST_SQL = `select * from scheduled_sends where owner_email = $1 and account_email = $2 and status in ('waiting', 'sending', 'failed')
order by send_at limit 200`;

// Which drafts on a Drafts page are scheduled. $1 owner, $2 inbox, $3 draft ids.
export const FOR_DRAFTS_SQL = `select * from scheduled_sends where owner_email = $1 and account_email = $2 and draft_id = any($3::text[])
and status in ('waiting', 'sending', 'failed')`;

export const COUNT_SQL = `select count(*)::int as n from scheduled_sends where owner_email = $1 and account_email = $2 and status in ('waiting', 'sending', 'failed')`;

// The message a stuck send is left with.
export const STUCK_NOTE = "It may or may not have gone out. Look in Sent before sending it again.";
