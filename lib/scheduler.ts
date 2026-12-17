import { log } from "./log.ts";
import "server-only";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { asSystem } from "./scope.ts";
import { expireRemoved } from "./tokens.ts";
import { runDue as runDueReminders } from "./reminders.ts";
import { cleanupUploads } from "./uploads.ts";
import { runClickQueue } from "./unsubscribe.ts";
import { runDue as runDueTriage } from "./autorun.ts";
import { housekeeping } from "./proposals.ts";
import { learnDue } from "./learning.ts";
import { drainPush, pushTick, renewWatches } from "./push.ts";
import { keepVoiceBible } from "./voicebible.ts";
import { runOpsCheck } from "./opscheck.ts";
import { runAgentJobs } from "./agentjob.ts";
import { runDueSends } from "./scheduledsends.ts";
import { runDueRules } from "./forever-server.ts";
import { ANY_WAITING_SQL } from "./triageagent.ts";
import {
  CLAIM_SLOT_SQL,
  RECORD_CRON_SQL,
  cronSlot,
  taskNamed,
  FINISH_SLOT_SQL,
  PURGE_RUNS_SQL,
  TASKS,
  TICK_MS,
  countsOf,
  describeTimes,
  dueRuns,
  errorLine,
  formatCounts,
  type Task,
  type TaskFn,
  type TaskName,
  type TaskResult,
} from "./schedule.ts";

// Runs lib/schedule.ts: what each scheduled task does (the cron routes and the built-in runner call
// the same functions), and the runner itself.

// ---- The tasks (each returns what its cron route answers, minus `ok`) ----

// Every conversation whose reminder is due comes back, for all owners and inboxes, then composer
// uploads nobody sent within a week are cleared (lib/uploads.ts).
// Each task spans every account (lib/scope.ts); the per-owner work inside names its account.
export async function reminderTask() {
  return asSystem("reminders", reminderRounds);
}

async function reminderRounds() {
  let total = { returned: 0, cancelled: 0, failed: 0 };
  // Up to four rounds of 25 so a backlog clears in one run.
  for (let i = 0; i < 4; i++) {
    const r = await runDueReminders({ limit: 25 });
    total = { returned: total.returned + r.returned, cancelled: total.cancelled + r.cancelled, failed: total.failed + r.failed };
    if (r.failed || r.returned + r.cancelled < 25) break;
  }
  const uploadsRemoved = await cleanupUploads().catch((e) => (log.error("upload cleanup", e), 0));
  return { ...total, uploadsRemoved };
}

// Presses the button on every sender's page still waiting for a click, for all owners. Items normally
// get their first try right after ⌘D; this is the second try and the catch-up for anything that timed out.
export async function unsubscribeTask() {
  return asSystem("unsubscribes", () => runClickQueue({ budgetMs: 240_000 }));
}

// Auto triage for every inbox that is on and due, then proposal housekeeping (undecided batches expire
// after 7 days, History is deleted after 30), then learning (lib/learning.ts): running mailbox studies
// go on and every studied inbox's Gmail history is read.
export async function autotriageTask() {
  return asSystem("autotriage", autotriageRounds);
}

async function autotriageRounds() {
  const runs = await runDueTriage();
  const kept = await housekeeping(null);
  const learned = await learnDue(90_000).catch((e) => (log.error("cron learning", e), null));
  return { runs: runs.map((r) => ({ items: r.items, candidates: r.candidates, costUsd: r.costUsd, error: r.error })), ...kept, learned };
}

// Gmail push (lib/push.ts): renews every linked inbox's watch (and stops those no longer linked, or
// all of them when push is switched off), then reads any inbox left waiting in the push queue.
export async function gmailPushTask() {
  return asSystem("gmail push", pushRounds);
}

async function pushRounds() {
  const watches = await renewWatches(120_000);
  const queue = watches.on ? await drainPush({ budgetMs: 60_000 }) : null;
  return { ...watches, ...(queue ? { queue } : {}) };
}

// The voice bible (lib/voicebible.ts): the similarity index and the weekly voice profile per kind,
// for every studied inbox where either is configured.
export async function voiceTask() {
  return asSystem("voice", () => keepVoiceBible(240_000));
}

// Operations (lib/opscheck.ts): the audit log past its year is deleted, then the alert check posts to
// ALERT_WEBHOOK_URL what is wrong (nothing when unset).
// The ops check, then the edition's own daily work (lib/edition.ts daily: the cloud closes last month's
// AI usage bills). A failing edition run is logged and counted, never failing the ops check.
export async function opsTask() {
  const ops = await asSystem("ops", () => runOpsCheck());
  const { edition } = await import("./editionserver.ts");
  const gone = await asSystem("removed users", () => expireRemoved()).catch((e) => (log.error("removed users", e), { expiredTokens: 0 }));
  const ed = await asSystem("edition daily", () => edition().daily()).catch((e) => (log.error("edition daily", e), { editionFailed: 1 }));
  return { ...ops, ...gone, ...ed };
}

// What each name in the schedule table calls.
// Send later (lib/scheduledsends.ts): every scheduled email whose time has come, for all owners, in
// rounds of 20 within one run.
export async function sendLaterTask() {
  return asSystem("send later", async () => {
    const total = { sent: 0, failed: 0, stuck: 0 };
    for (let i = 0; i < 5; i++) {
      const r = await runDueSends({ limit: 20 });
      total.sent += r.sent;
      total.failed += r.failed;
      total.stuck += r.stuck;
      if (r.sent + r.failed < 20) break;
    }
    return total;
  });
}

// Retention rules (lib/forever-server.ts): every rule that is on and due deletes what it names.
export async function retentionTask() {
  return runDueRules();
}

export const TASK_FNS: Record<TaskFn, () => Promise<TaskResult>> = { reminderTask, unsubscribeTask, autotriageTask, gmailPushTask, voiceTask, opsTask, sendLaterTask, retentionTask };

// A Vercel Cron call (the /api/cron/* routes): runs the task exactly as before, and records the run in
// scheduled_runs like the built-in runner does, so the alert check sees a failed or missing run. The
// record never stops or fails the task.
export async function cronRun(name: TaskName, fn: () => Promise<TaskResult>): Promise<TaskResult> {
  const task = taskNamed(name);
  const slot = (task ? cronSlot(task, Date.now()) : new Date()).toISOString();
  const claimer = `cron:${randomBytes(3).toString("hex")}`;
  const recorded = await asSystem("schedule", () => q(RECORD_CRON_SQL, [name, slot, claimer]))
    .then((r) => r.length > 0)
    .catch((e) => (log.error("schedule record failed", e, { task: name }), false));
  let error: string | null = null;
  let counts: Record<string, number | boolean> = {};
  try {
    const out = await fn();
    counts = countsOf(out);
    return out;
  } catch (e) {
    error = errorLine(e);
    throw e;
  } finally {
    if (recorded) await asSystem("schedule", () => q(FINISH_SLOT_SQL, [name, slot, claimer, error, JSON.stringify(counts)])).catch((e) => log.error("schedule record failed", e, { task: name }));
  }
}

// ---- The built-in runner (not on Vercel; switch in lib/schedule.ts runnerSetting) ----

const busy = new Set<TaskName>();
let agentBusy = false;

// Server jobs (an agent's triage pass, lib/agentjob.ts) left waiting: a stretch that yielded, or one
// whose kick didn't run. One drain at a time per process.
async function agentTick(): Promise<void> {
  if (agentBusy) return;
  agentBusy = true;
  try {
    if ((await q(ANY_WAITING_SQL)).length) await runAgentJobs();
  } catch (e) {
    log.error("agent jobs tick", e);
  } finally {
    agentBusy = false;
  }
}

// One look: claim and start every task whose latest slot nobody has run yet. Returns the claimed ones.
export async function tick(claimer: string, now = Date.now(), tasks: readonly Task[] = TASKS): Promise<TaskName[]> {
  const started: TaskName[] = [];
  // With Gmail push on, inboxes a push marked and nobody has read yet are read here (lib/push.ts).
  pushTick();
  void agentTick();
  for (const { task, slot } of dueRuns(tasks, now)) {
    if (busy.has(task.name)) continue;
    let won: { tries: number }[];
    try {
      won = await q<{ tries: number }>(CLAIM_SLOT_SQL, [task.name, slot.toISOString(), claimer]);
    } catch (e) {
      log.error("schedule database unreachable", e);
      return started;
    }
    if (!won.length) continue;
    busy.add(task.name);
    started.push(task.name);
    void runClaimed(task, slot, claimer, won[0].tries).finally(() => busy.delete(task.name));
  }
  return started;
}

async function runClaimed(task: Task, slot: Date, claimer: string, tries: number) {
  const at = slot.toISOString().slice(0, 16) + "Z";
  const t0 = Date.now();
  if (!task.quiet) log.info("schedule started", { task: task.name, slot: at, tries });
  let error: string | null = null;
  let counts: Record<string, number | boolean> = {};
  try {
    counts = countsOf(await TASK_FNS[task.fn]());
  } catch (e) {
    error = errorLine(e);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (error) log.error("schedule failed", undefined, { task: task.name, slot: at, secs, error });
  else if (!task.quiet || Object.values(counts).some((v) => v)) log.info("schedule finished", { task: task.name, slot: at, secs, counts: formatCounts(counts) });
  try {
    await q(FINISH_SLOT_SQL, [task.name, slot.toISOString(), claimer, error, JSON.stringify(counts)]);
    await q(PURGE_RUNS_SQL);
  } catch (e) {
    log.error("schedule record failed", e, { task: task.name });
  }
}

// Starts the runner once per server process (instrumentation.ts): a first look shortly after start,
// then one a minute. The timers never keep the process alive on their own.
export function startScheduler(why: string): void {
  const g = globalThis as unknown as { __smScheduler?: string };
  if (g.__smScheduler) return;
  const claimer = `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;
  g.__smScheduler = claimer;
  log.info("schedule runner on", { why, times: `${TASKS.map(describeTimes).join("; ")} UTC` });
  // The tasks span every account (lib/scope.ts); per-owner work inside them names its account.
  setTimeout(() => void asSystem("scheduler", () => tick(claimer)), 10_000).unref();
  setInterval(() => void asSystem("scheduler", () => tick(claimer)), TICK_MS).unref();
}
