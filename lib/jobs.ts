// AI jobs (docs/ROADMAP.md 5.4): one skill run (draft, profile, triage) waiting for a worker, the
// Sterling Mail process on the owner's own always-on computer that runs Claude Code on the owner's own
// plan (`angel worker`, cli/sterling.mjs). The server queues the job with the material and the JSON
// schema; a worker long-waits on GET /api/jobs/next, claims it with one conditional update, runs it and
// posts the answer; the client that asked long-waits on GET /api/jobs/:id. Pure: the table, the SQL,
// and how a row reads at a given moment. lib/workers.ts runs it.

export type Skill = "draft" | "profile" | "triage";
import { APP_NAME } from "./brand.ts";
export const SKILLS: Skill[] = ["draft", "profile", "triage"];
// Jobs the server runs itself, not a worker (roadmap M2.7): `triage_agent` is the auto-triage pass as
// a tool-using agent on the owner's API key, which can take longer than one function may run
// (lib/agentjob.ts). Workers ask only for SKILLS (GET /api/jobs/next checks the list), so they never
// claim one of these.
export type ServerJob = "triage_agent";
export const SERVER_JOBS: ServerJob[] = ["triage_agent"];
export type JobKind = Skill | ServerJob;

// A job nobody claims within 2 minutes is dropped: whoever asked has stopped waiting by then.
export const UNCLAIMED_MS = 2 * 60_000;
// A worker counts as online when it asked for work (or said it is still busy) in the last 2 minutes.
export const ONLINE_MS = 2 * 60_000;
// A job is claimed at most twice: a worker that dies mid-run gets one retry, by any worker.
export const MAX_TRIES = 2;
// How long Claude Code may take per skill before the worker gives up (the claim lasts 30 s longer).
// A server job's run_seconds is the longest one stretch may hold its claim before it counts as lapsed.
export const RUN_SECONDS: Record<JobKind, number> = { draft: 120, profile: 300, triage: 300, triage_agent: 300 };
// The long waits: the worker's and the client's, inside a 60 s function.
export const MAX_WAIT_S = 50;
// Mail stays in the table only while a job is live; the rows themselves go after a day.
export const KEEP_HOURS = 24;

// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const JOBS_SCHEMA = `
create table if not exists ai_jobs (
  id text primary key,
  owner_email text not null,
  account_email text not null default '',
  skill text not null,
  input jsonb not null default '{}',
  meta jsonb not null default '{}',
  status text not null default 'waiting',
  tries integer not null default 0,
  run_seconds integer not null default 120,
  worker_id text,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  queued_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz
);
create index if not exists ai_jobs_queue on ai_jobs (owner_email, status, queued_at);
-- Workers are access tokens of kind 'worker' (lib/tokens.ts): what they said about themselves, the
-- owner's on/off switch, and when they last finished a job. last_used_at is when they last checked in.
alter table api_tokens add column if not exists worker_info jsonb;
alter table api_tokens add column if not exists worker_enabled boolean not null default true;
alter table api_tokens add column if not exists last_job_at timestamptz;
`;

// What the worker gets: the prompt, never anything else of the mailbox.
export type JobInput = { system: string; prompt: string; schema: unknown; model: string; timeoutMs: number };
export type JobStatus = "waiting" | "running" | "finishing" | "done" | "failed" | "expired";
export type JobRow = {
  id: string;
  owner_email: string;
  account_email: string;
  skill: Skill;
  status: JobStatus;
  tries: number;
  run_seconds: number;
  worker_id: string | null;
  result: unknown;
  error: string | null;
  queued_at: string | Date;
  claimed_at: string | Date | null;
};
export type JobView = { id: string; skill: Skill; status: "waiting" | "running" | "done" | "failed"; result?: unknown; error?: string };

const t = (d: string | Date | null) => (d ? new Date(d).getTime() : 0);

// Can a worker take this row now? Waiting and fresh, or claimed by a worker that went quiet past its
// run time and not yet retried. The same test sits in the update itself, so two claims can't both win.
const CLAIMABLE = (j = "") => `((${j}status = 'waiting' and ${j}queued_at > now() - interval '${UNCLAIMED_MS / 1000} seconds')
    or (${j}status = 'running' and ${j}tries < ${MAX_TRIES} and ${j}claimed_at < now() - make_interval(secs => ${j}run_seconds + 30)))`;

// $1 owner, $2 worker (token id), $3 skills it can run (text[]). The oldest claimable job, or nothing.
export const CLAIM_NEXT_SQL = `with next as (
    select id from ai_jobs where owner_email = $1 and skill = any($3::text[]) and ${CLAIMABLE()}
    order by created_at limit 1 for update skip locked
  )
  update ai_jobs j set status = 'running', worker_id = $2, tries = j.tries + 1, claimed_at = now()
  from next where j.id = next.id and ${CLAIMABLE("j.")}
  returning j.id, j.skill, j.input, j.tries, j.run_seconds`;

// $1 job, $2 worker. Only the worker holding the claim may answer, once; returns what finishing needs.
export const CLAIM_FINISH_SQL = `update ai_jobs set status = 'finishing', claimed_at = now()
  where id = $1 and worker_id = $2 and status = 'running'
  returning id, owner_email, account_email, skill, meta`;

// $1 job, $2 status ('done' | 'failed'), $3 result (jsonb or null), $4 error. The mail goes with it.
export const SETTLE_SQL = `update ai_jobs set status = $2, result = $3::jsonb, error = $4, finished_at = now(), input = '{}'::jsonb, meta = '{}'::jsonb
  where id = $1 and status = 'finishing'`;

// $1 job, $2 worker, $3 error, $4 worth another try (the run timed out or crashed). A plain failure
// (Claude Code signed out, at its limit, declined) is final; a retry goes back to the queue once.
export const FAIL_SQL = `update ai_jobs set
    status = case when $4 and tries < ${MAX_TRIES} then 'waiting' else 'failed' end,
    queued_at = now(), worker_id = case when $4 and tries < ${MAX_TRIES} then null else worker_id end, error = $3,
    finished_at = case when $4 and tries < ${MAX_TRIES} then null else now() end,
    input = case when $4 and tries < ${MAX_TRIES} then input else '{}'::jsonb end,
    meta = case when $4 and tries < ${MAX_TRIES} then meta else '{}'::jsonb end
  where id = $1 and worker_id = $2 and status = 'running'
  returning id, status, owner_email, account_email, skill`;

// Housekeeping, run when a job is queued: drop the mail of worker jobs nobody took, and old rows.
// Server jobs wait longer between stretches and expire on their own (lib/agentjob.ts).
export const EXPIRE_SQL = `update ai_jobs set status = 'expired', input = '{}'::jsonb, meta = '{}'::jsonb, finished_at = now()
  where status = 'waiting' and queued_at < now() - interval '${UNCLAIMED_MS / 1000} seconds' and skill in (${SKILLS.map((k) => `'${k}'`).join(", ")})`;
export const PURGE_SQL = `delete from ai_jobs where created_at < now() - interval '${KEEP_HOURS} hours'`;

// A live job of this skill for this inbox, so a second one isn't queued behind it. $1 owner, $2 inbox, $3 skill.
export const LIVE_SQL = `select id from ai_jobs where owner_email = $1 and account_email = $2 and skill = $3
  and (${CLAIMABLE()} or (status = 'running' and claimed_at > now() - make_interval(secs => run_seconds + 30)) or status = 'finishing')
  limit 1`;

// How a row reads to the client waiting on it at `now`.
export function jobView(r: JobRow, now: number): JobView {
  const base = { id: r.id, skill: r.skill };
  const staleAt = t(r.claimed_at) + (r.run_seconds + 30) * 1000;
  switch (r.status) {
    case "done":
      return { ...base, status: "done", result: typeof r.result === "string" ? JSON.parse(r.result) : r.result };
    case "failed":
      return { ...base, status: "failed", error: r.error || "The worker couldn't finish this." };
    case "expired":
      return { ...base, status: "failed", error: "No worker picked this up within 2 minutes." };
    case "waiting":
      return now - t(r.queued_at) > UNCLAIMED_MS ? { ...base, status: "failed", error: "No worker picked this up within 2 minutes." } : { ...base, status: "waiting" };
    case "finishing":
      return now - t(r.claimed_at) > UNCLAIMED_MS ? { ...base, status: "failed", error: "The answer came back but couldn't be saved." } : { ...base, status: "running" };
    case "running":
      if (now < staleAt) return { ...base, status: "running" };
      if (r.tries >= MAX_TRIES || now > staleAt + UNCLAIMED_MS) return { ...base, status: "failed", error: "The worker stopped before it finished." };
      return { ...base, status: "waiting" };
  }
}

// ── Workers ───────────────────────────────────────────────────────────────────────────────────────

// What a worker says about itself (POST /api/jobs/heartbeat), cleaned: nothing that identifies the
// Claude account beyond signed in or not, and the plan type.
export type EngineInfo = { installed: boolean; signedIn: boolean | null; plan: string; version: string };
export type WorkerInfo = { host: string; version: string; engine: "claude" | "codex"; claude: EngineInfo; codex: EngineInfo; lastError: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
function engine(v: unknown): EngineInfo {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return { installed: o.installed === true, signedIn: typeof o.signedIn === "boolean" ? o.signedIn : null, plan: str(o.plan, 40), version: str(o.version, 40) };
}
export function cleanWorkerInfo(raw: unknown): WorkerInfo {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { host: str(o.host, 80), version: str(o.version, 40), engine: o.engine === "codex" ? "codex" : "claude", claude: engine(o.claude), codex: engine(o.codex), lastError: str(o.lastError, 300) };
}

export type Worker = { id: string; label: string; enabled: boolean; info: WorkerInfo | null; createdAt: number; lastSeenAt: number | null; lastJobAt: number | null; online: boolean };

export const isOnline = (w: Pick<Worker, "enabled" | "lastSeenAt">, now: number) => w.enabled && w.lastSeenAt != null && now - w.lastSeenAt < ONLINE_MS;

// "3 minutes ago", "2 hours ago", "4 days ago".
export function ago(ms: number, now: number): string {
  const m = Math.max(1, Math.round((now - ms) / 60_000));
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

// Draft for me with no worker online and no other writer: what to say instead (a 503).
export function offlineMessage(workers: Worker[], now: number): string {
  const mac = `or open this email in the ${APP_NAME} Mac app and press Draft for me there`;
  const on = workers.filter((w) => w.enabled);
  if (!workers.length) return `Draft for me needs Claude Code: open this email in the ${APP_NAME} Mac app and press Draft for me, or set up a worker on an always-on Mac (Settings → AI connections).`;
  if (!on.length) return `Your worker${workers.length === 1 ? ` “${workers[0].label}” is` : "s are"} switched off in Settings → AI connections. Switch it on, ${mac}.`;
  const last = [...on].sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))[0];
  const when = last.lastSeenAt ? `hasn't checked in since ${ago(last.lastSeenAt, now)}` : "hasn't checked in yet";
  return `Your worker “${last.label}” ${when}, so it can't write this now. Check that it's on and awake, ${mac}.`;
}
