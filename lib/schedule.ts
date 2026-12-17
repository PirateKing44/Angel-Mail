// Scheduled work (docs/OPEN-SOURCE-PLAN.md 4.2, roadmap F.6): the cron side of the jobs, next to the
// AI job queue in lib/jobs.ts. One table says which tasks exist, when each is due and what it runs. On
// Vercel, Vercel Cron calls the routes in vercel.json (which stays the source there; a test checks the
// two agree). Anywhere else (Docker, a laptop, `next start` on a server) a built-in runner started from
// instrumentation.ts checks every minute which tasks are due and claims each run with one conditional
// insert (N8), so two processes or replicas never run the same slot twice. Pure: the table, the cron
// math, the switch, the SQL and what a finished run may log. lib/scheduler.ts runs it.

export type TaskName = "reminders" | "unsubscribes" | "autotriage" | "gmailpush" | "voice" | "ops" | "sendlater" | "retention";
// What a task reports back: the same object its cron route answers with (counts, never mail).
export type TaskResult = Record<string, unknown>;
export type TaskFn = "reminderTask" | "unsubscribeTask" | "autotriageTask" | "gmailPushTask" | "voiceTask" | "opsTask" | "sendLaterTask" | "retentionTask";
export type Task = {
  name: TaskName;
  // One entry per vercel.json cron: the route Vercel calls and when (UTC, 5-field cron).
  crons: { path: string; schedule: string }[];
  // More times only the built-in runner uses (Vercel Hobby runs a cron at most once a day).
  runnerCrons?: string[];
  // The function in lib/scheduler.ts that the route and the runner both call (named, not imported,
  // so this table stays pure and every server file that reads the schema doesn't load the tasks).
  fn: TaskFn;
  // Runs often and mostly finds nothing: the runner logs it only when it did something or failed.
  quiet?: boolean;
};

export const TASKS: readonly Task[] = [
  {
    // Conversations whose reminder is due come back; composer uploads nobody sent are cleared.
    name: "reminders",
    crons: [{ path: "/api/cron/reminders", schedule: "0 12 * * *" }],
    fn: "reminderTask",
  },
  {
    // The second try at unsubscribe pages that need a button pressed.
    name: "unsubscribes",
    crons: [{ path: "/api/cron/unsubscribes", schedule: "30 12 * * *" }],
    fn: "unsubscribeTask",
  },
  {
    // Auto triage for every inbox that is on and due, proposal housekeeping, then learning.
    name: "autotriage",
    crons: [
      { path: "/api/cron/autotriage", schedule: "0 11 * * *" },
      { path: "/api/cron/autotriage?slot=midday", schedule: "0 17 * * *" },
      { path: "/api/cron/autotriage?slot=evening", schedule: "0 23 * * *" },
    ],
    fn: "autotriageTask",
  },
  {
    // Gmail push (lib/gmailpush.ts): every inbox's watch renewed (it lasts 7 days), and any inbox
    // still waiting in the push queue read. Does nothing unless push is configured.
    name: "gmailpush",
    crons: [{ path: "/api/cron/gmailpush", schedule: "15 13 * * *" }],
    fn: "gmailPushTask",
  },
  {
    // The voice bible (M2.6): the similarity index of sent replies when an embedding model is set,
    // and each voice profile per kind of contact once it is a week old, for owners who switched it
    // on. Daily (Vercel Hobby runs a cron at most once a day); with neither configured it reads nothing.
    name: "voice",
    crons: [{ path: "/api/cron/voice", schedule: "0 13 * * *" }],
    fn: "voiceTask",
  },
  {
    // Operations (M4.5): the audit log past its 365 days is deleted, and the alert check
    // (lib/alerts.ts) posts to ALERT_WEBHOOK_URL when something is wrong. Daily on Vercel, after the
    // morning's tasks; every 15 minutes in the built-in runner.
    name: "ops",
    crons: [{ path: "/api/cron/ops", schedule: "30 14 * * *" }],
    runnerCrons: ["*/15 * * * *"],
    fn: "opsTask",
  },
  {
    // Send later (roadmap UI.14, lib/sendlater.ts): every email whose time has come goes out. Every 5
    // minutes (2026-11-11: every minute would keep Neon's database from ever idling), so
    // "tomorrow 8:00 AM" leaves by 8:05; sooner when the Inbox is open (sendDueSoon).
    name: "sendlater",
    crons: [{ path: "/api/cron/sendlater", schedule: "*/5 * * * *" }],
    fn: "sendLaterTask",
    quiet: true,
  },
  {
    // Retention rules (roadmap CL.2, lib/forever.ts): mail the owner chose to delete forever once it is
    // old, at most RULE_DAILY_MAX emails per rule a day. Each rule waits 20 hours after it is saved.
    name: "retention",
    crons: [{ path: "/api/cron/retention", schedule: "45 13 * * *" }],
    fn: "retentionTask",
  },
];

export function taskNamed(name: string): Task | undefined {
  return TASKS.find((t) => t.name === name);
}

// How often the runner looks. A run starts within a minute of its slot.
export const TICK_MS = 60_000;
// A slot missed while the server was down or the laptop asleep still runs when it comes back, if it
// is at most this late. Only the latest slot of a task runs, never a backlog. Every task checks for
// itself what is due (reminders by time, auto triage by each inbox's last run), so a late run is safe.
export const MAX_LATE_MS = 12 * 3600_000;
// A claim whose process died mid-run (no finish after this long) can be taken over, once.
export const STALE_MINUTES = 30;
export const MAX_TRIES = 2;
// Finished runs are kept this long, then deleted.
export const KEEP_DAYS = 30;

// ---- Cron expressions (minute hour day-of-month month day-of-week, UTC) ----

export type Cron = { minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean };

const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function field(text: string, [lo, hi]: [number, number], what: string): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Bad cron ${what}: ${text}`);
    const from = m[1] === "*" ? lo : Number(m[2]);
    const to = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? hi : from;
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    if (from < lo || to > hi || from > to || step < 1) throw new Error(`Bad cron ${what}: ${text}`);
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): Cron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Bad cron (needs 5 fields): ${expr}`);
  const names = ["minute", "hour", "day of month", "month", "day of week"];
  const [minute, hour, dom, month, dow] = parts.map((p, i) => field(p, RANGES[i], names[i]));
  if (dow.has(7)) dow.add(0); // 7 is Sunday too
  return { minute, hour, dom, month, dow, domAny: parts[2] === "*", dowAny: parts[4] === "*" };
}

// Does the cron fire in the minute that starts at `t` (UTC)? Day of month and day of week, when both
// are restricted, match if either does (as cron has always read them).
export function cronMatches(c: Cron, t: Date): boolean {
  if (!c.minute.has(t.getUTCMinutes()) || !c.hour.has(t.getUTCHours()) || !c.month.has(t.getUTCMonth() + 1)) return false;
  const dom = c.dom.has(t.getUTCDate());
  const dow = c.dow.has(t.getUTCDay());
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dow;
  if (c.dowAny) return dom;
  return dom || dow;
}

// The latest minute at or before `now` the cron fired, if it is at most `withinMs` ago.
export function lastSlot(expr: string | Cron, now: number, withinMs = MAX_LATE_MS): Date | null {
  const c = typeof expr === "string" ? parseCron(expr) : expr;
  const start = Math.floor(now / 60_000) * 60_000;
  for (let t = start; t >= now - withinMs; t -= 60_000) {
    const d = new Date(t);
    if (cronMatches(c, d)) return d;
  }
  return null;
}

// What should run at `now`: for each task, its latest slot across all its crons (with the runner's
// own times unless `runner` is false: Vercel Cron), if recent enough.
export function dueRuns(tasks: readonly Task[], now: number, withinMs = MAX_LATE_MS, runner = true): { task: Task; slot: Date }[] {
  const out: { task: Task; slot: Date }[] = [];
  for (const task of tasks) {
    let best: Date | null = null;
    for (const c of [...task.crons.map((x) => x.schedule), ...(runner ? task.runnerCrons ?? [] : [])]) {
      const s = lastSlot(c, now, withinMs);
      if (s && (!best || s > best)) best = s;
    }
    if (best) out.push({ task, slot: best });
  }
  return out;
}

// "12:00, 17:00 UTC" for the start-up line.
export function describeTimes(task: Task): string {
  const times = [...task.crons.map((c) => c.schedule), ...(task.runnerCrons ?? [])].map((c) => {
    const [m, h] = c.split(/\s+/);
    return /^\d+$/.test(m) && /^\d+$/.test(h) ? `${h.padStart(2, "0")}:${m.padStart(2, "0")}` : c;
  });
  return `${task.name} ${times.join(", ")}`;
}

// ---- The switch ----

type Env = Record<string, string | undefined>;

// SM_RUNNER=on|off. Unset: on, except on Vercel (Vercel Cron runs the tasks there; a function can't
// keep a timer) and in the demo mailbox (made-up mail; SM_RUNNER=on runs it there too).
export function runnerSetting(env: Env, demo: boolean): { on: boolean; why: string } {
  const v = (env.SM_RUNNER || "").trim().toLowerCase();
  if (env.VERCEL) return { on: false, why: v === "on" ? "SM_RUNNER=on is ignored on Vercel: Vercel Cron runs the tasks (vercel.json)" : "on Vercel: Vercel Cron runs the tasks" };
  if (v === "off") return { on: false, why: "SM_RUNNER=off" };
  if (v === "on") return { on: true, why: "SM_RUNNER=on" };
  const note = v ? ` (SM_RUNNER=${v} isn't on or off; using the default)` : "";
  if (demo) return { on: false, why: `demo mailbox: set SM_RUNNER=on to run the scheduled tasks${note}` };
  return { on: true, why: `default${note}` };
}

// ---- The claim (N8) ----

// One row per task and slot. The primary key is the claim: the first insert wins.
export const SCHEDULE_SCHEMA = `
create table if not exists scheduled_runs (
  task text not null,
  slot timestamptz not null,
  claimed_by text not null,
  tries integer not null default 1,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error text,
  result jsonb,
  primary key (task, slot)
);
`;

// $1 task, $2 slot, $3 who claims (host:pid:random). Returns a row only to the one claimer that may
// run it: the first, or the one taking over a claim that went quiet for STALE_MINUTES without
// finishing (once). Everyone else gets nothing.
export const CLAIM_SLOT_SQL = `insert into scheduled_runs as r (task, slot, claimed_by) values ($1, $2, $3)
  on conflict (task, slot) do update set claimed_by = excluded.claimed_by, tries = r.tries + 1, started_at = now(), error = null
  where r.finished_at is null and r.tries < ${MAX_TRIES} and r.started_at < now() - interval '${STALE_MINUTES} minutes'
  returning r.tries`;

// $1 task, $2 slot, $3 claimer, $4 error or null, $5 result counts (jsonb). Only the holder finishes it.
export const FINISH_SLOT_SQL = `update scheduled_runs set finished_at = now(), error = $4, result = $5::jsonb
  where task = $1 and slot = $2 and claimed_by = $3 and finished_at is null`;

// A Vercel Cron call is recorded too (lib/scheduler.ts cronRun), so the alert check sees failed and
// missed runs there as well. It never stops the run: a second delivery of the same slot runs as it
// always did, only unrecorded. $1 task, $2 slot, $3 who.
export const RECORD_CRON_SQL = `insert into scheduled_runs (task, slot, claimed_by) values ($1, $2, $3) on conflict (task, slot) do nothing returning tries`;

// The slot a Vercel Cron call belongs to: the task's latest Vercel time at or before now (Hobby may
// call up to an hour late), else the current minute.
export function cronSlot(task: Task, now: number): Date {
  return dueRuns([task], now, MAX_LATE_MS, false)[0]?.slot ?? new Date(Math.floor(now / 60_000) * 60_000);
}

export const PURGE_RUNS_SQL = `delete from scheduled_runs where slot < now() - interval '${KEEP_DAYS} days'`;

// ---- What a finished run may log and keep ----

// Numbers and yes/no only, one level deep ("learned.studies"), lists as their length. A task's result
// never carries mail, but this keeps it that way in the log and the table whatever a task returns.
export function countsOf(result: unknown): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  if (!result || typeof result !== "object") return out;
  const put = (k: string, v: unknown, depth: number) => {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v)) out[k] = v.length;
    else if (v && typeof v === "object" && depth === 0) for (const [k2, v2] of Object.entries(v)) put(`${k}.${k2}`, v2, 1);
  };
  for (const [k, v] of Object.entries(result)) if (k !== "ok") put(k, v, 0);
  return out;
}

export function formatCounts(c: Record<string, number | boolean>): string {
  const parts = Object.entries(c).map(([k, v]) => `${k} ${v}`);
  return parts.length ? parts.join(", ") : "nothing to report";
}

// An error for the log and the table: its message, one line, short.
export function errorLine(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\s+/g, " ").trim().slice(0, 200) || "failed";
}
