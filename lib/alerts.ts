// Alerts (roadmap M4.5, docs/OPEN-SOURCE-PLAN.md 5.4): a scheduled look at what /api/health knows,
// the AI job queue, the scheduled tasks, the Gmail push queue and the sends of the last hour, and a
// message to a webhook (Slack- and Discord-compatible JSON) when something is wrong. Off unless
// ALERT_WEBHOOK_URL is set (a secret: it is the channel's write key). The message carries names and
// counts only, never an address, a subject or an error text from a task.
//
// Each problem has a key. Sending it is claimed with one conditional upsert on `ops_alerts` (N8), so
// two runners, or a run that overlaps the next, never post the same problem twice; it is posted again
// after REPEAT_HOURS while it lasts, and once more as resolved when it clears. Pure: the checks, the
// message, the SQL and the URL rule; lib/opscheck.ts gathers the facts and posts.

import type { HealthFacts } from "./health.ts";
import { lastSlot, MAX_LATE_MS, type Task } from "./schedule.ts";

// How bad is bad. Generous on purpose: a worker can be off for a while, Gmail can be slow.
export const LIMITS = {
  jobWaitMinutes: 60, // the oldest AI job nobody took
  pushWaitMinutes: 30, // the oldest inbox in the push queue nobody read
  pushInboxes: 50, // inboxes waiting in the push queue at once
  failedSends: 1, // failed sends in the last hour
  runGraceMinutes: 60, // a task's slot this long ago with no run is missed
  stuckMinutes: 90, // a claimed run with no finish
};
// A problem that lasts is posted again after this long.
export const REPEAT_HOURS = 24;
// Cleared problems are forgotten after this long.
export const KEEP_CLEARED_DAYS = 30;

export type Problem = { key: string; text: string };

// The latest run of each task, as scheduled_runs has it (LATEST_RUNS_SQL).
export type RunRow = { task: string; slot: Date | string; started_at: Date | string; finished_at: Date | string | null; error: string | null };

export type OpsFacts = {
  health: HealthFacts;
  // Whether the built-in runner runs here, or Vercel Cron (the runner-only times count only with the runner).
  runner: boolean;
  tasks: readonly Task[];
  runs: RunRow[] | null; // null: the table isn't there yet
  push: { inboxes: number; oldestSeconds: number } | null;
  failedSends: number | null;
};

const time = (v: Date | string) => (v instanceof Date ? v : new Date(v)).getTime();
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + " UTC";
const mins = (s: number) => Math.round(s / 60);

// The latest slot of a task at or before `now - grace`, as far back as a slot may still run.
export function expectedSlot(task: Task, now: number, runner: boolean, graceMs = LIMITS.runGraceMinutes * 60_000): number | null {
  const crons = [...task.crons.map((c) => c.schedule), ...(runner ? task.runnerCrons ?? [] : [])];
  let best: number | null = null;
  for (const c of crons) {
    const s = lastSlot(c, now - graceMs, MAX_LATE_MS * 2);
    if (s && (best === null || s.getTime() > best)) best = s.getTime();
  }
  return best;
}

export function scheduleProblems(tasks: readonly Task[], runs: RunRow[], now: number, runner: boolean): Problem[] {
  const out: Problem[] = [];
  const latest = new Map(runs.map((r) => [r.task, r]));
  for (const t of tasks) {
    const r = latest.get(t.name);
    // A task that has never run under this code isn't judged (a new install, the demo, a copy with
    // its runner elsewhere): only one that ran before and stopped.
    if (!r) continue;
    if (r.finished_at && r.error) out.push({ key: `schedule.failed:${t.name}`, text: `The scheduled task ${t.name} failed at ${hhmm(time(r.slot))} (see the server log).` });
    else if (!r.finished_at && now - time(r.started_at) > LIMITS.stuckMinutes * 60_000) out.push({ key: `schedule.stuck:${t.name}`, text: `The scheduled task ${t.name} started at ${hhmm(time(r.started_at))} and hasn't finished.` });
    const want = expectedSlot(t, now, runner);
    if (want !== null && time(r.slot) < want) out.push({ key: `schedule.missed:${t.name}`, text: `The scheduled task ${t.name} didn't run at ${hhmm(want)}.` });
  }
  return out;
}

// Everything wrong right now, in a fixed order.
export function findProblems(f: OpsFacts, now = Date.now()): Problem[] {
  const out: Problem[] = [];
  const h = f.health;
  if (!h.database.ok) return [{ key: "health.database", text: "The database doesn't answer." }];
  if ("upToDate" in h.migrations && h.migrations.upToDate === false) out.push({ key: "health.migrations", text: "The database hasn't run every migration this code has (or one was edited after it ran)." });
  if (!h.demo && !h.mail.gmail) out.push({ key: "health.mail", text: "No mail provider is set up (the Google client id or secret is missing)." });
  if (h.jobs.present && h.jobs.waitingSeconds > LIMITS.jobWaitMinutes * 60) out.push({ key: "jobs.waiting", text: `An AI job has waited ${mins(h.jobs.waitingSeconds)} min for a worker (is the worker off?).` });
  if (f.runs) out.push(...scheduleProblems(f.tasks, f.runs, now, f.runner));
  if (f.push && f.push.inboxes > 0 && (f.push.oldestSeconds > LIMITS.pushWaitMinutes * 60 || f.push.inboxes >= LIMITS.pushInboxes)) {
    out.push({ key: "push.backlog", text: `${f.push.inboxes} ${f.push.inboxes === 1 ? "inbox waits" : "inboxes wait"} in the Gmail push queue, the oldest for ${mins(f.push.oldestSeconds)} min.` });
  }
  if (f.failedSends !== null && f.failedSends >= LIMITS.failedSends) out.push({ key: "sends.failed", text: `${f.failedSends} ${f.failedSends === 1 ? "send" : "sends"} failed in the last hour.` });
  return out;
}

// The webhook's body: Slack reads `text`, Discord `content`; each ignores the other.
export function webhookBody(app: string, version: string, problems: Problem[], resolved: string[]): { text: string; content: string } {
  const lines: string[] = [];
  if (problems.length) lines.push(`${app} needs a look (${version}):`, ...problems.map((p) => `• ${p.text}`));
  if (resolved.length) lines.push(`${problems.length ? "Resolved" : `${app}: resolved`}: ${resolved.join(", ")}`);
  const text = lines.join("\n").slice(0, 1900);
  return { text, content: text };
}

// ALERT_WEBHOOK_URL: public https only (lib/safefetch.ts checks the address again when it posts).
export function alertUrl(env: Record<string, string | undefined>): { url: string | null; problem: string | null } {
  const raw = (env.ALERT_WEBHOOK_URL || "").trim();
  if (!raw) return { url: null, problem: null };
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return { url: null, problem: "ALERT_WEBHOOK_URL must be an https address" };
    if (u.username || u.password) return { url: null, problem: "ALERT_WEBHOOK_URL can't carry a user name or password" };
    return { url: u.toString(), problem: null };
  } catch {
    return { url: null, problem: "ALERT_WEBHOOK_URL isn't a URL" };
  }
}

// Without the database there is no claim: one process posts the database problem at most this often.
export const NO_DB_REPEAT_MS = 60 * 60_000;
export const mayPostWithoutDb = (last: number | undefined, now: number) => last === undefined || now - last >= NO_DB_REPEAT_MS;

// ---- The table (a system table: no one's data; lib/datamap.ts) ----

export const ALERTS_SCHEMA = `
create table if not exists ops_alerts (
  key text primary key,
  first_at timestamptz not null default now(),
  last_sent_at timestamptz not null default now(),
  cleared_at timestamptz,
  sent integer not null default 1
);
`;

// $1 key, $2 hours before it is posted again. A row back: this caller posts it. A new problem
// inserts; a known one is taken only when it had cleared, or it was posted over $2 hours ago.
export const CLAIM_ALERT_SQL = `insert into ops_alerts as a (key) values ($1)
  on conflict (key) do update set last_sent_at = now(), sent = a.sent + 1, cleared_at = null,
    first_at = case when a.cleared_at is not null then now() else a.first_at end
  where a.cleared_at is not null or a.last_sent_at < now() - make_interval(hours => $2::int)
  returning key`;

// The post failed: let the next look try again. $1 key.
export const UNCLAIM_ALERT_SQL = `update ops_alerts set last_sent_at = to_timestamp(0) where key = $1`;

// $1 the keys wrong now (text[]). Every other open one clears, once; those come back to post as resolved.
export const CLEAR_ALERTS_SQL = `update ops_alerts set cleared_at = now() where cleared_at is null and not (key = any($1::text[])) returning key`;

export const PURGE_ALERTS_SQL = `delete from ops_alerts where cleared_at < now() - interval '${KEEP_CLEARED_DAYS} days'`;

// The latest run of every task.
export const LATEST_RUNS_SQL = `select distinct on (task) task, slot, started_at, finished_at, error from scheduled_runs order by task, slot desc`;

export const PUSH_BACKLOG_SQL = `select count(*)::int as inboxes, coalesce(extract(epoch from now() - min(dirty_at))::int, 0) as oldest from push_queue where dirty_at is not null`;

// Sends in the last hour that failed outright or reached nobody (the audit log, lib/audit.ts).
export const FAILED_SENDS_SQL = `select count(*)::int as n from audit_events where at > now() - interval '1 hour'
  and (action = 'send_failed' or (action = 'send' and coalesce((details->>'delivered')::int, 1) = 0))`;
