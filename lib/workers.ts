import "server-only";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import {
  CLAIM_NEXT_SQL,
  EXPIRE_SQL,
  FAIL_SQL,
  LIVE_SQL,
  PURGE_SQL,
  RUN_SECONDS,
  cleanWorkerInfo,
  isOnline,
  jobView,
  type JobInput,
  type JobKind,
  type JobRow,
  type JobView,
  type Skill,
  type Worker,
  type WorkerInfo,
} from "./jobs.ts";
import { jobIn, jobOut } from "./stored.ts";

// Workers and their job queue (lib/jobs.ts): the owner's always-on computers running `angel worker`.
// Everything here is either the owner's session (list, switch, queue, wait) or a worker's own token
// (claim, fail, heartbeat); lib/jobresult.ts takes the answers.

const ms = (d: string | Date | null) => (d ? new Date(d).getTime() : null);
const json = <T,>(v: unknown) => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
export const sleep = (n: number) => new Promise((r) => setTimeout(r, n));

type WRow = { id: string; label: string; worker_enabled: boolean; worker_info: unknown; created_at: string | Date; last_used_at: string | Date | null; last_job_at: string | Date | null };

export async function listWorkers(owner: string): Promise<Worker[]> {
  const rows = await q<WRow>(
    "select id, label, worker_enabled, worker_info, created_at, last_used_at, last_job_at from api_tokens where owner_email = $1 and kind = 'worker' order by created_at",
    [owner],
  );
  const now = Date.now();
  return rows.map((r) => {
    const w: Worker = {
      id: r.id,
      label: r.label,
      enabled: !!r.worker_enabled,
      info: r.worker_info ? cleanWorkerInfo(json(r.worker_info)) : null,
      createdAt: ms(r.created_at)!,
      lastSeenAt: ms(r.last_used_at),
      lastJobAt: ms(r.last_job_at),
      online: false,
    };
    return { ...w, online: isOnline(w, now) };
  });
}

// The worker to hand a job to: online, switched on, seen most recently. Null: none.
export async function onlineWorker(owner: string): Promise<Worker | null> {
  return (await listWorkers(owner)).filter((w) => w.online).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))[0] || null;
}

export async function setWorkerEnabled(owner: string, id: string, enabled: boolean): Promise<void> {
  await q("update api_tokens set worker_enabled = $3 where owner_email = $1 and id = $2 and kind = 'worker'", [owner, id, enabled]);
}

export async function saveHeartbeat(workerId: string, info: unknown): Promise<WorkerInfo> {
  const clean = cleanWorkerInfo(info);
  await q("update api_tokens set worker_info = $2::jsonb, last_used_at = now() where id = $1 and kind = 'worker'", [workerId, JSON.stringify(clean)]);
  return clean;
}

// Queues one job. `input` is all the worker will see; `meta` stays here for finishing it.
export async function enqueue(owner: string, account: string, skill: JobKind, input: Omit<JobInput, "timeoutMs">, meta: Record<string, unknown> = {}): Promise<string> {
  await q(EXPIRE_SQL).catch(() => undefined);
  await q(PURGE_SQL).catch(() => undefined);
  const id = randomBytes(9).toString("base64url");
  const run = RUN_SECONDS[skill];
  await q("insert into ai_jobs (id, owner_email, account_email, skill, input, meta, run_seconds) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)", [
    id,
    owner,
    account,
    skill,
    // The prompt (mail inside) and meta are stored encrypted until the job settles (lib/stored.ts).
    jobIn.json({ ...input, timeoutMs: run * 1000 }),
    jobIn.json(meta),
    run,
  ]);
  return id;
}

export async function hasLiveJob(owner: string, account: string, skill: JobKind): Promise<boolean> {
  return (await q(LIVE_SQL, [owner, account, skill])).length > 0;
}

export type ClaimedJob = { id: string; skill: Skill; input: JobInput; tries: number };

// The worker's long wait: claims the oldest job it can run, checking every 1.5 s, for up to `waitMs`.
export async function nextJob(owner: string, workerId: string, skills: Skill[], waitMs: number, signal?: AbortSignal): Promise<ClaimedJob | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const r = await q<{ id: string; skill: Skill; input: unknown; tries: number }>(CLAIM_NEXT_SQL, [owner, workerId, skills]);
    if (r[0]) return { id: r[0].id, skill: r[0].skill, input: jobOut<JobInput>(r[0].input)!, tries: r[0].tries };
    if (Date.now() + 1500 > until || signal?.aborted) return null;
    await sleep(1500);
  }
}

export async function failJob(workerId: string, id: string, error: string, retry: boolean): Promise<{ status: string; owner_email: string; account_email: string; skill: Skill } | null> {
  const r = await q<{ status: string; owner_email: string; account_email: string; skill: Skill }>(FAIL_SQL, [id, workerId, error.slice(0, 300) || "The worker couldn't finish this.", retry]);
  return r[0] || null;
}

async function readJob(owner: string, id: string): Promise<JobView | null> {
  const r = await q<JobRow>("select id, owner_email, account_email, skill, status, tries, run_seconds, worker_id, result, error, queued_at, claimed_at from ai_jobs where id = $1 and owner_email = $2", [
    id,
    owner,
  ]);
  return r[0] ? jobView({ ...r[0], result: jobOut(r[0].result) }, Date.now()) : null;
}

// The client's long wait: until the job is done or failed, or `waitMs` passes (then it asks again).
export async function waitForJob(owner: string, id: string, waitMs: number, signal?: AbortSignal): Promise<JobView | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const v = await readJob(owner, id);
    if (!v || v.status === "done" || v.status === "failed") return v;
    if (Date.now() + 1000 > until || signal?.aborted) return v;
    await sleep(1000);
  }
}
