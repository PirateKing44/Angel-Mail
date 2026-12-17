import "server-only";
import { q } from "./db.ts";
import { log } from "./log.ts";
import { config } from "./config.ts";
import { isDemo } from "./auth.ts";
import { safeFetch } from "./safefetch.ts";
import { healthFacts } from "./healthfacts.ts";
import { purgeAudit } from "./auditlog.ts";
import { runnerSetting, TASKS } from "./schedule.ts";
import {
  CLAIM_ALERT_SQL,
  CLEAR_ALERTS_SQL,
  FAILED_SENDS_SQL,
  LATEST_RUNS_SQL,
  PURGE_ALERTS_SQL,
  PUSH_BACKLOG_SQL,
  REPEAT_HOURS,
  UNCLAIM_ALERT_SQL,
  alertUrl,
  findProblems,
  mayPostWithoutDb,
  webhookBody,
  type OpsFacts,
  type Problem,
  type RunRow,
} from "./alerts.ts";

// Runs lib/alerts.ts: gathers the facts, decides what is wrong, claims each problem once (N8) and
// posts what this caller won to ALERT_WEBHOOK_URL. Called by the `ops` scheduled task, in the system
// scope (lib/scheduler.ts).

const exists = async (table: string) => !!(await q<{ ok: boolean }>("select to_regclass($1) is not null as ok", [table]))[0]?.ok;

async function gather(): Promise<OpsFacts> {
  const health = await healthFacts();
  const facts: OpsFacts = { health, runner: runnerSetting(process.env, isDemo()).on, tasks: TASKS, runs: null, push: null, failedSends: null };
  if (!health.database.ok) return facts;
  // Each part on its own: one that fails leaves the others standing (and isn't cleared below).
  const part = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (e) {
      log.error("ops check part", e, { part: what });
      return null;
    }
  };
  facts.runs = await part("runs", async () => ((await exists("scheduled_runs")) ? await q<RunRow>(LATEST_RUNS_SQL) : []));
  facts.push = await part("push", async () => {
    if (!(await exists("push_queue"))) return { inboxes: 0, oldestSeconds: 0 };
    const [r] = await q<{ inboxes: number; oldest: number }>(PUSH_BACKLOG_SQL);
    return { inboxes: Number(r?.inboxes ?? 0), oldestSeconds: Number(r?.oldest ?? 0) };
  });
  facts.failedSends = await part("sends", async () => Number((await q<{ n: number }>(FAILED_SENDS_SQL))[0]?.n ?? 0));
  return facts;
}

async function post(url: string, body: unknown): Promise<boolean> {
  try {
    const r = await safeFetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", accept: "application/json, text/plain, */*", "user-agent": "AngelMail-Alerts/1.0" } }, "alert webhook");
    if (r.status >= 200 && r.status < 300) return true;
    log.warn("alert webhook refused", { status: r.status });
    return false;
  } catch (e) {
    log.error("alert webhook", e);
    return false;
  }
}

const g = globalThis as unknown as { __smNoDbAlert?: number };

export type OpsResult = { auditPurged: number; alerts: "off" | "on"; problems: number; posted: number; resolved: number };

export async function runOpsCheck(now = Date.now()): Promise<OpsResult> {
  const auditPurged = await purgeAudit().catch((e) => (log.error("audit purge", e), 0));
  const { url, problem } = alertUrl(process.env);
  if (problem) log.warn("alerts off", { why: problem });
  if (!url) return { auditPurged, alerts: "off", problems: 0, posted: 0, resolved: 0 };

  const app = config().app.name;
  const facts = await gather();
  const problems = findProblems(facts, now);
  const version = facts.health.version;

  // No database, no claim: one post per process an hour.
  if (!facts.health.database.ok) {
    if (!mayPostWithoutDb(g.__smNoDbAlert, now)) return { auditPurged, alerts: "on", problems: problems.length, posted: 0, resolved: 0 };
    g.__smNoDbAlert = now;
    const ok = await post(url, webhookBody(app, version, problems, []));
    return { auditPurged, alerts: "on", problems: problems.length, posted: ok ? problems.length : 0, resolved: 0 };
  }

  const won: Problem[] = [];
  for (const p of problems) if ((await q(CLAIM_ALERT_SQL, [p.key, REPEAT_HOURS])).length) won.push(p);
  // Only what was fully looked at may clear: a part that couldn't be read keeps its alerts open.
  const unknown = [facts.runs === null ? "schedule." : "", facts.push === null ? "push." : "", facts.failedSends === null ? "sends." : ""].filter(Boolean);
  const keep = problems.map((p) => p.key);
  if (unknown.length) {
    const open = await q<{ key: string }>("select key from ops_alerts where cleared_at is null");
    keep.push(...open.map((r) => r.key).filter((k) => unknown.some((u) => k.startsWith(u))));
  }
  const resolved = (await q<{ key: string }>(CLEAR_ALERTS_SQL, [keep])).map((r) => r.key);
  await q(PURGE_ALERTS_SQL).catch(() => undefined);

  if (!won.length && !resolved.length) return { auditPurged, alerts: "on", problems: problems.length, posted: 0, resolved: 0 };
  const ok = await post(url, webhookBody(app, version, won, resolved));
  if (!ok) for (const p of won) await q(UNCLAIM_ALERT_SQL, [p.key]).catch(() => undefined);
  log.info("ops check", { problems: problems.length, posted: ok ? won.length : 0, resolved: resolved.length });
  return { auditPurged, alerts: "on", problems: problems.length, posted: ok ? won.length : 0, resolved: ok ? resolved.length : 0 };
}
