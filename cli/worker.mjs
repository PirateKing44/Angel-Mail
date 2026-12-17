// `angel worker`: the owner's always-on computer writes for the phone (docs/ROADMAP.md M1). It
// connects out to Sterling Mail (no open port, no tunnel), long-waits for a job (GET /api/jobs/next,
// up to 50 s, about 70 requests an hour when idle), runs it with Claude Code on the owner's own plan
// (cli/claude-code.mjs: no tools, no MCP, no CLAUDE.md or memory, JSON schema), and posts the answer.
// Its token (smw_, Settings → AI connections) can claim jobs and answer them, nothing else: it can't
// read other mail, call MCP tools or send. It logs job ids and timings, never mail.
//
// Run it only where it should run all the time (a LaunchAgent made by cli/install-worker.sh); on a
// laptop the Mac app's Draft for me does the same on demand.
import { hostname } from "node:os";
import { claudeStatus, codexStatus, runClaude, runCodex } from "./claude-code.mjs";

export const WORKER_VERSION = "1";
export const WAIT_S = 50;
export const HEARTBEAT_MS = 15 * 60_000; // idle: say who we are now and then
export const BUSY_BEAT_MS = 60_000; // while a job runs: still here, so Draft for me still counts on us
export const OFF_SLEEP_MS = 5 * 60_000; // switched off in Settings: ask again in 5 minutes
export const MAX_BACKOFF_MS = 60_000;
export const SKILLS = ["draft", "profile", "triage"];

export class WorkerAuthError extends Error {}

const stamp = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const sleeper = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

// Network trouble waits a little longer each time: 5 s, 10 s, 20 s… up to a minute.
export const backoff = (failures) => Math.min(MAX_BACKOFF_MS, 5000 * 2 ** Math.max(0, failures - 1));

export function makeWorker({
  url,
  token,
  engine = "claude",
  skills = SKILLS,
  fetchFn = fetch,
  runners = { claude: runClaude, codex: runCodex },
  status = () => ({ claude: claudeStatus(), codex: codexStatus() }),
  log = (m) => process.stdout.write(`${stamp()} ${m}\n`),
  sleep = sleeper,
  now = Date.now,
  host = hostname().replace(/\.local$/, ""),
} = {}) {
  const base = url.replace(/\/$/, "");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" };
  let lastError = "";

  async function call(path, init = {}, signal) {
    const r = await fetchFn(`${base}${path}`, { ...init, headers, signal });
    if (r.status === 401) throw new WorkerAuthError("The worker's token was refused. Make a new one in Settings → AI connections, then run angel worker login.");
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error(j?.error || `Server answered ${r.status}`);
    return j;
  }

  // Asking Claude Code whether it is signed in takes seconds, so it is asked on the 15-minute check-in
  // and after a failure, not on the busy beats.
  let known = null;
  const heartbeat = (signal, fresh = true) => {
    if (fresh || !known) known = status();
    return call("/api/jobs/heartbeat", { method: "POST", body: JSON.stringify({ host, version: WORKER_VERSION, engine, ...known, lastError }) }, signal);
  };

  async function runJob(job, signal) {
    const started = now();
    log(`job ${job.id}: ${job.skill}, try ${job.tries}`);
    const beat = setInterval(() => heartbeat(undefined, false).catch(() => undefined), BUSY_BEAT_MS);
    let r;
    try {
      const run = engine === "codex" ? runners.codex : runners.claude;
      r = await run({ system: job.input.system, prompt: job.input.prompt, schema: job.input.schema, model: job.input.model }, { timeoutMs: job.input.timeoutMs || 120_000 });
    } catch (e) {
      r = { ok: false, error: String(e?.message || e) };
    } finally {
      clearInterval(beat);
    }
    lastError = r.ok ? "" : r.error;
    const body = r.ok ? { ok: true, json: r.json, engine } : { ok: false, error: r.error, retry: !!r.timedOut };
    const answer = await call(`/api/jobs/${encodeURIComponent(job.id)}/result`, { method: "POST", body: JSON.stringify(body) }, signal).catch((e) => {
      if (e instanceof WorkerAuthError) throw e;
      return { status: `not saved (${e.message})` };
    });
    log(`job ${job.id}: ${r.ok ? "answered" : `failed: ${r.error}`} in ${Math.round((now() - started) / 1000)} s, ${answer.status}`);
    // A sign-in problem goes into the next heartbeat, so Settings shows it.
    if (!r.ok) await heartbeat().catch(() => undefined);
    return r.ok;
  }

  // The loop. `once`: stop after one job or one empty wait (for trying it by hand).
  async function run({ once = false, signal } = {}) {
    let failures = 0;
    let lastBeat = 0;
    let off = false;
    log(`worker on ${host} for ${base}, ${engine === "codex" ? "Codex" : "Claude Code"}, skills ${skills.join(",")}`);
    while (!signal?.aborted) {
      try {
        if (now() - lastBeat >= HEARTBEAT_MS) {
          const hb = await heartbeat(signal);
          if (!lastBeat) log(`checked in as “${hb.label}”${hb.enabled === false ? " (switched off)" : ""}`);
          lastBeat = now();
        }
        const n = await call(`/api/jobs/next?wait=${WAIT_S}&skills=${skills.join(",")}`, {}, signal);
        if (failures) log("back online");
        failures = 0;
        if (n.enabled === false) {
          if (!off) log("switched off in Settings → AI connections; asking again every 5 minutes");
          off = true;
          if (once) return { ran: false, off: true };
          await sleep(OFF_SLEEP_MS, signal);
          continue;
        }
        if (off) log("switched on again");
        off = false;
        if (n.job) {
          const ok = await runJob(n.job, signal);
          if (once) return { ran: true, ok };
        } else if (once) return { ran: false };
      } catch (e) {
        if (e instanceof WorkerAuthError) throw e;
        if (signal?.aborted) break;
        failures++;
        const wait = backoff(failures);
        log(`can't reach ${base} (${e?.cause?.code || e.message}); trying again in ${Math.round(wait / 1000)} s`);
        if (once) throw e;
        await sleep(wait, signal);
      }
    }
    return { ran: false, stopped: true };
  }

  return { run, runJob, heartbeat };
}
