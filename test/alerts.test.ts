import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  ALERTS_SCHEMA,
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
  scheduleProblems,
  webhookBody,
  type OpsFacts,
} from "../lib/alerts.ts";
import { TASKS, taskNamed } from "../lib/schedule.ts";
import type { HealthFacts } from "../lib/health.ts";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";
import { INSERT_AUDIT_SQL } from "../lib/audit.ts";

const at = (iso: string) => new Date(iso).getTime();
const healthy: HealthFacts = {
  version: "0.1.0+abc1234",
  demo: false,
  database: { ok: true, engine: "postgres", ms: 4 },
  migrations: { tracked: true, applied: 8, latest: "0008_audit_log", upToDate: true },
  mail: { gmail: true },
  jobs: { present: true, waitingSeconds: 0 },
};
const facts = (over: Partial<OpsFacts> = {}): OpsFacts => ({ health: healthy, runner: true, tasks: TASKS, runs: [], push: { inboxes: 0, oldestSeconds: 0 }, failedSends: 0, ...over });

test("a healthy server has no problems", () => {
  assert.deepEqual(findProblems(facts(), at("2026-11-01T15:00:00Z")), []);
});

test("health, jobs, push and sends each raise their own problem, with counts and no addresses", () => {
  const keys = (f: OpsFacts) => findProblems(f, at("2026-11-01T15:00:00Z")).map((p) => p.key);
  assert.deepEqual(keys(facts({ health: { ...healthy, database: { ok: false, engine: "postgres" } } })), ["health.database"]);
  assert.deepEqual(keys(facts({ health: { ...healthy, migrations: { tracked: true, applied: 7, latest: "0007_accounts_rls", upToDate: false } } })), ["health.migrations"]);
  assert.deepEqual(keys(facts({ health: { ...healthy, mail: { gmail: false } } })), ["health.mail"]);
  // The demo has no mail provider, on purpose.
  assert.deepEqual(keys(facts({ health: { ...healthy, demo: true, mail: { gmail: false } } })), []);
  assert.deepEqual(keys(facts({ health: { ...healthy, jobs: { present: true, waitingSeconds: 59 * 60 } } })), []);
  assert.deepEqual(keys(facts({ health: { ...healthy, jobs: { present: true, waitingSeconds: 61 * 60 } } })), ["jobs.waiting"]);
  assert.deepEqual(keys(facts({ push: { inboxes: 2, oldestSeconds: 5 * 60 } })), []);
  assert.deepEqual(keys(facts({ push: { inboxes: 2, oldestSeconds: 31 * 60 } })), ["push.backlog"]);
  assert.deepEqual(keys(facts({ push: { inboxes: 50, oldestSeconds: 10 } })), ["push.backlog"]);
  const sends = findProblems(facts({ failedSends: 3 }));
  assert.deepEqual(sends, [{ key: "sends.failed", text: "3 sends failed in the last hour." }]);
  // Parts that couldn't be read aren't judged.
  assert.deepEqual(keys(facts({ runs: null, push: null, failedSends: null })), []);
});

test("scheduled tasks: a failed, stuck or missed run is a problem; one that never ran isn't judged", () => {
  const now = at("2026-11-01T15:00:00Z");
  const ran = (task: string, slot: string, extra: Partial<{ finished_at: string | null; error: string | null; started_at: string }> = {}) => ({ task, slot, started_at: slot, finished_at: slot, error: null, ...extra });
  const reminders = [taskNamed("reminders")!];
  assert.deepEqual(scheduleProblems(reminders, [], now, true), []);
  assert.deepEqual(scheduleProblems(reminders, [ran("reminders", "2026-11-01T12:00:00Z")], now, true), []);
  assert.deepEqual(
    scheduleProblems(reminders, [ran("reminders", "2026-11-01T12:00:00Z", { error: "fetch failed for pat@x.com" })], now, true),
    [{ key: "schedule.failed:reminders", text: "The scheduled task reminders failed at 12:00 UTC (see the server log)." }],
  );
  // The task's own error text (which could name anyone) never goes in the alert.
  assert.ok(!JSON.stringify(scheduleProblems(reminders, [ran("reminders", "2026-11-01T12:00:00Z", { error: "pat@x.com" })], now, true)).includes("pat@"));
  assert.deepEqual(scheduleProblems(reminders, [ran("reminders", "2026-11-01T12:00:00Z", { finished_at: null })], now, true).map((p) => p.key), ["schedule.stuck:reminders"]);
  // Yesterday's run, and today's 12:00 slot is over an hour ago: missed.
  assert.deepEqual(scheduleProblems(reminders, [ran("reminders", "2026-10-31T12:00:00Z")], now, true).map((p) => p.key), ["schedule.missed:reminders"]);
  // Within the hour of grace: not yet.
  assert.deepEqual(scheduleProblems(reminders, [ran("reminders", "2026-10-31T12:00:00Z")], at("2026-11-01T12:40:00Z"), true), []);
  // ops: every 15 minutes with the runner, daily at 14:30 on Vercel.
  const ops = [taskNamed("ops")!];
  assert.deepEqual(scheduleProblems(ops, [ran("ops", "2026-11-01T13:00:00Z")], now, true).map((p) => p.key), ["schedule.missed:ops"]);
  assert.deepEqual(scheduleProblems(ops, [ran("ops", "2026-11-01T13:00:00Z")], now, false), []);
});

test("the webhook body is Slack- and Discord-shaped, short, and lists what resolved", () => {
  const b = webhookBody("Angel Mail", "0.1.0", [{ key: "sends.failed", text: "2 sends failed in the last hour." }], ["jobs.waiting"]);
  assert.equal(b.text, b.content);
  assert.match(b.text, /^Angel Mail needs a look \(0\.1\.0\):\n• 2 sends failed in the last hour\.\nResolved: jobs\.waiting$/);
  assert.equal(webhookBody("Angel Mail", "0.1.0", [], ["health.mail"]).text, "Angel Mail: resolved: health.mail");
  assert.ok(webhookBody("A", "v", Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`, text: "x".repeat(50) })), []).text.length <= 1900);
});

test("ALERT_WEBHOOK_URL: off when unset, https only, no credentials in it", () => {
  assert.deepEqual(alertUrl({}), { url: null, problem: null });
  assert.equal(alertUrl({ ALERT_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X" }).url, "https://hooks.slack.com/services/T/B/X");
  assert.match(alertUrl({ ALERT_WEBHOOK_URL: "http://hooks.example.com/x" }).problem!, /https/);
  assert.match(alertUrl({ ALERT_WEBHOOK_URL: "https://u:p@hooks.example.com/x" }).problem!, /password/);
  assert.match(alertUrl({ ALERT_WEBHOOK_URL: "not a url" }).problem!, /isn't a URL/);
  assert.equal(mayPostWithoutDb(undefined, 0), true);
  assert.equal(mayPostWithoutDb(0, 59 * 60_000), false);
  assert.equal(mayPostWithoutDb(0, 60 * 60_000), true);
});

async function alertsDb() {
  const pg = new PGlite();
  await pg.exec(ALERTS_SCHEMA);
  const claim = (key: string) => pg.query(CLAIM_ALERT_SQL, [key, REPEAT_HOURS]).then((r) => r.rows.length === 1);
  return { pg, claim };
}

test("de-dup: two checks at once post a problem once; again only after REPEAT_HOURS", async () => {
  const { pg, claim } = await alertsDb();
  const won = await Promise.all([claim("sends.failed"), claim("sends.failed"), claim("sends.failed")]);
  assert.equal(won.filter(Boolean).length, 1);
  assert.equal(await claim("sends.failed"), false);
  // Another problem is its own claim.
  assert.equal(await claim("jobs.waiting"), true);
  // A day later it is posted again, once.
  await pg.query(`update ops_alerts set last_sent_at = now() - interval '${REPEAT_HOURS + 1} hours' where key = 'sends.failed'`);
  assert.deepEqual(await Promise.all([claim("sends.failed"), claim("sends.failed")]).then((r) => r.filter(Boolean).length), 1);
  // A failed post gives it back, so the next look tries again.
  await pg.query(UNCLAIM_ALERT_SQL, ["sends.failed"]);
  assert.equal(await claim("sends.failed"), true);
});

test("a problem that clears is resolved once, and comes back as new if it returns", async () => {
  const { pg, claim } = await alertsDb();
  await claim("sends.failed");
  await claim("jobs.waiting");
  const clear = (now: string[]) => pg.query<{ key: string }>(CLEAR_ALERTS_SQL, [now]).then((r) => r.rows.map((x) => x.key));
  assert.deepEqual(await clear(["jobs.waiting"]), ["sends.failed"]);
  assert.deepEqual(await clear(["jobs.waiting"]), []);
  // It returns: posted again straight away, not held back by the repeat window.
  assert.equal(await claim("sends.failed"), true);
  // Cleared ones are forgotten after a while.
  await clear([]);
  await pg.query("update ops_alerts set cleared_at = now() - interval '31 days'");
  await pg.query(PURGE_ALERTS_SQL);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from ops_alerts")).rows[0].n, 0);
});

test("the facts' SQL runs on the real schema: latest runs, push backlog, failed sends from the audit log", async () => {
  const pg = new PGlite();
  await migrate(pg, MIGRATIONS);
  await pg.query("insert into scheduled_runs (task, slot, claimed_by, finished_at, error) values ('reminders', '2026-10-31T12:00:00Z', 'a', now(), null), ('reminders', '2026-11-01T12:00:00Z', 'b', now(), 'boom')");
  const runs = (await pg.query<{ task: string; error: string | null }>(LATEST_RUNS_SQL)).rows;
  assert.deepEqual(runs.map((r) => [r.task, r.error]), [["reminders", "boom"]]);
  await pg.query("insert into push_queue (account_email, dirty_at) values ('a@x.com', now() - interval '40 minutes'), ('b@x.com', null)");
  const [p] = (await pg.query<{ inboxes: number; oldest: number }>(PUSH_BACKLOG_SQL)).rows;
  assert.equal(p.inboxes, 1);
  assert.ok(p.oldest >= 40 * 60 - 5);
  const send = (action: string, details: object) => pg.query(INSERT_AUDIT_SQL, ["o@x.com", "owner", null, null, action, null, null, JSON.stringify(details)]);
  await send("send", { recipients: 2, delivered: 2, failed: 0 });
  await send("send", { recipients: 2, delivered: 0, failed: 2 });
  await send("send_failed", { recipients: 1 });
  assert.equal((await pg.query<{ n: number }>(FAILED_SENDS_SQL)).rows[0].n, 2);
});
