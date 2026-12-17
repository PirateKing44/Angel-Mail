import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  CLAIM_SLOT_SQL,
  RECORD_CRON_SQL,
  cronSlot,
  FINISH_SLOT_SQL,
  MAX_LATE_MS,
  PURGE_RUNS_SQL,
  SCHEDULE_SCHEMA,
  TASKS,
  countsOf,
  cronMatches,
  describeTimes,
  dueRuns,
  errorLine,
  formatCounts,
  lastSlot,
  parseCron,
  runnerSetting,
  taskNamed,
} from "../lib/schedule.ts";

const at = (iso: string) => new Date(iso).getTime();

test("the schedule table and vercel.json name the same routes at the same times", () => {
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as { crons: { path: string; schedule: string }[] };
  const ours = TASKS.flatMap((t) => t.crons);
  const key = (c: { path: string; schedule: string }) => `${c.path} @ ${c.schedule}`;
  assert.deepEqual(ours.map(key).sort(), vercel.crons.map(key).sort());
  // Every route Vercel calls exists, and every task names a function and a route of its own.
  for (const c of vercel.crons) {
    const route = new URL(`../app${c.path.split("?")[0]}/route.ts`, import.meta.url);
    assert.ok(readFileSync(route, "utf8").includes("export async function GET"), c.path);
  }
  assert.equal(new Set(TASKS.map((t) => t.name)).size, TASKS.length);
  assert.deepEqual(TASKS.map((t) => t.fn).sort(), ["autotriageTask", "gmailPushTask", "opsTask", "reminderTask", "retentionTask", "sendLaterTask", "unsubscribeTask", "voiceTask"]);
  for (const t of TASKS) for (const c of t.crons) parseCron(c.schedule);
});

test("every cron route calls its task's function from lib/scheduler.ts, recorded under its name", () => {
  for (const t of TASKS) {
    const route = readFileSync(new URL(`../app${t.crons[0].path.split("?")[0]}/route.ts`, import.meta.url), "utf8");
    assert.ok(route.includes(`import { cronRun, ${t.fn} } from "@/lib/scheduler.ts"`), t.name);
    assert.ok(route.includes(`await cronRun("${t.name}", ${t.fn})`), t.name);
  }
  const scheduler = readFileSync(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
  for (const t of TASKS) assert.ok(scheduler.includes(`export async function ${t.fn}(`), t.fn);
});

test("cron parsing: numbers, stars, lists, ranges, steps; bad ones throw", () => {
  const c = parseCron("*/15 9-17 * * 1-5");
  assert.deepEqual([...c.minute], [0, 15, 30, 45]);
  assert.deepEqual([...c.hour], [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...parseCron("0 0 * * 7").dow].sort(), [0, 7]);
  assert.deepEqual([...parseCron("5,10 0 * * *").minute], [5, 10]);
  for (const bad of ["", "0 12 * *", "60 0 * * *", "0 24 * * *", "a 0 * * *", "5-1 0 * * *", "*/0 0 * * *", "0 0 0 * *"]) {
    assert.throws(() => parseCron(bad), bad);
  }
});

test("cron matching is in UTC, and day-of-month OR day-of-week when both are set", () => {
  const noon = parseCron("0 12 * * *");
  assert.ok(cronMatches(noon, new Date("2026-11-01T12:00:00Z")));
  assert.ok(!cronMatches(noon, new Date("2026-11-01T12:01:00Z")));
  assert.ok(!cronMatches(noon, new Date("2026-11-01T11:00:00Z")));
  const both = parseCron("0 0 1 * 1"); // the 1st, or any Monday
  assert.ok(cronMatches(both, new Date("2026-11-01T00:00:00Z"))); // Sunday the 1st
  assert.ok(cronMatches(both, new Date("2026-11-02T00:00:00Z"))); // Monday
  assert.ok(!cronMatches(both, new Date("2026-11-03T00:00:00Z")));
  const mondays = parseCron("0 0 * * 1");
  assert.ok(!cronMatches(mondays, new Date("2026-11-01T00:00:00Z")));
});

test("lastSlot: the latest firing at or before now, within the late window", () => {
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T12:00:00Z"))?.toISOString(), "2026-11-01T12:00:00.000Z");
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T12:00:59.900Z"))?.toISOString(), "2026-11-01T12:00:00.000Z");
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T18:30:00Z"))?.toISOString(), "2026-11-01T12:00:00.000Z");
  // Before today's slot: yesterday's is 23 h late, past the window.
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T11:59:00Z")), null);
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T23:59:00Z"))?.toISOString(), "2026-11-01T12:00:00.000Z");
  assert.equal(lastSlot("0 12 * * *", at("2026-11-02T00:01:00Z")), null);
  assert.equal(lastSlot("0 12 * * *", at("2026-11-01T13:00:00Z"), 30 * 60_000), null);
  assert.equal(MAX_LATE_MS, 12 * 3600_000);
});

test("dueRuns: one run per task, its latest slot across all its crons", () => {
  const byName = (now: number) => Object.fromEntries(dueRuns(TASKS, now).map((r) => [r.task.name, r.slot.toISOString()]));
  assert.deepEqual(byName(at("2026-11-01T12:45:00Z")), {
    reminders: "2026-11-01T12:00:00.000Z",
    unsubscribes: "2026-11-01T12:30:00.000Z",
    autotriage: "2026-11-01T11:00:00.000Z",
    // The runner's own times: every 15 minutes.
    ops: "2026-11-01T12:45:00.000Z",
    // Send later: every 5 minutes.
    sendlater: "2026-11-01T12:45:00.000Z",
  });
  assert.equal(byName(at("2026-11-01T12:49:30Z")).sendlater, "2026-11-01T12:45:00.000Z");
  assert.deepEqual(byName(at("2026-11-01T17:00:10Z")).autotriage, "2026-11-01T17:00:00.000Z");
  // Early morning: yesterday's evening triage is the latest; yesterday's reminders are too late.
  assert.deepEqual(byName(at("2026-11-02T06:00:00Z")), { autotriage: "2026-11-01T23:00:00.000Z", ops: "2026-11-02T06:00:00.000Z", sendlater: "2026-11-02T06:00:00.000Z" });
  // Vercel Cron's view (no runner times): ops is the daily 14:30 slot.
  const vercel = (now: number) => Object.fromEntries(dueRuns(TASKS, now, MAX_LATE_MS, false).map((r) => [r.task.name, r.slot.toISOString()]));
  assert.equal(vercel(at("2026-11-01T12:45:00Z")).ops, undefined);
  assert.equal(vercel(at("2026-11-01T15:10:00Z")).ops, "2026-11-01T14:30:00.000Z");
  // The same minute asks for the same slot every time (so the claim, not the clock, decides).
  assert.deepEqual(byName(at("2026-11-01T12:00:05Z")), byName(at("2026-11-01T12:00:55Z")));
});

test("describeTimes reads the table for the start-up line", () => {
  assert.equal(describeTimes(taskNamed("autotriage")!), "autotriage 11:00, 17:00, 23:00");
  assert.equal(describeTimes(taskNamed("unsubscribes")!), "unsubscribes 12:30");
  assert.equal(describeTimes(taskNamed("ops")!), "ops 14:30, */15 * * * *");
  assert.equal(taskNamed("nope"), undefined);
});

test("the switch: on by default off Vercel, never on Vercel, off in the demo unless asked", () => {
  assert.equal(runnerSetting({}, false).on, true);
  assert.equal(runnerSetting({ SM_RUNNER: "off" }, false).on, false);
  assert.equal(runnerSetting({ SM_RUNNER: "OFF " }, false).on, false);
  assert.equal(runnerSetting({}, true).on, false);
  assert.match(runnerSetting({}, true).why, /SM_RUNNER=on/);
  assert.equal(runnerSetting({ SM_RUNNER: "on" }, true).on, true);
  assert.equal(runnerSetting({ VERCEL: "1" }, false).on, false);
  assert.equal(runnerSetting({ VERCEL: "1", SM_RUNNER: "on" }, false).on, false);
  assert.match(runnerSetting({ VERCEL: "1", SM_RUNNER: "on" }, false).why, /ignored on Vercel/);
  const odd = runnerSetting({ SM_RUNNER: "yes" }, false);
  assert.equal(odd.on, true);
  assert.match(odd.why, /isn't on or off/);
});

async function db() {
  const pg = new PGlite();
  await pg.exec(SCHEDULE_SCHEMA);
  const claim = (who: string, task = "reminders", slot = "2026-11-01T12:00:00Z") =>
    pg.query<{ tries: number }>(CLAIM_SLOT_SQL, [task, slot, who]).then((r) => r.rows);
  const row = (task = "reminders", slot = "2026-11-01T12:00:00Z") =>
    pg.query<{ claimed_by: string; tries: number; finished_at: Date | null; error: string | null; result: unknown }>(
      "select * from scheduled_runs where task = $1 and slot = $2", [task, slot]).then((r) => r.rows[0]);
  return { pg, claim, row };
}

test("two claimers, one slot: exactly one wins", async () => {
  const { claim, row } = await db();
  const results = await Promise.all([claim("mini:1"), claim("box:2"), claim("mini:1"), claim("box:2")]);
  const won = results.filter((r) => r.length === 1);
  assert.equal(won.length, 1);
  assert.equal(won[0][0].tries, 1);
  const r = await row();
  assert.ok(["mini:1", "box:2"].includes(r.claimed_by));
  // Later ticks in the same slot get nothing, finished or not.
  assert.deepEqual(await claim("other:3"), []);
});

test("other tasks and other slots don't block each other", async () => {
  const { claim } = await db();
  assert.equal((await claim("a", "reminders")).length, 1);
  assert.equal((await claim("b", "unsubscribes")).length, 1);
  assert.equal((await claim("c", "reminders", "2026-11-02T12:00:00Z")).length, 1);
  assert.equal((await claim("d", "reminders")).length, 0);
});

test("a claim that went quiet is taken over once; a finished one never", async () => {
  const { pg, claim, row } = await db();
  await claim("dead:1");
  await pg.query("update scheduled_runs set started_at = now() - interval '31 minutes'");
  const [a, b] = await Promise.all([claim("live:2"), claim("live:3")]);
  assert.equal([a, b].filter((r) => r.length).length, 1);
  assert.equal((a[0] || b[0]).tries, 2);
  // The dead claimer can't finish over the new holder.
  await pg.query(FINISH_SLOT_SQL, ["reminders", "2026-11-01T12:00:00Z", "dead:1", null, "{}"]);
  assert.equal((await row()).finished_at, null);
  // Quiet again: two tries are the limit.
  await pg.query("update scheduled_runs set started_at = now() - interval '31 minutes'");
  assert.deepEqual(await claim("live:4"), []);

  // Finished runs are never taken over, however old.
  const s = await db();
  await s.claim("ok:1");
  await s.pg.query(FINISH_SLOT_SQL, ["reminders", "2026-11-01T12:00:00Z", "ok:1", null, JSON.stringify({ returned: 2 })]);
  await s.pg.query("update scheduled_runs set started_at = now() - interval '2 hours'");
  assert.deepEqual(await s.claim("late:2"), []);
  const r = await s.row();
  assert.ok(r.finished_at);
  assert.deepEqual(r.result, { returned: 2 });
});

test("a fresh claim is not taken over", async () => {
  const { pg, claim } = await db();
  await claim("slow:1");
  await pg.query("update scheduled_runs set started_at = now() - interval '29 minutes'");
  assert.deepEqual(await claim("eager:2"), []);
});

test("old runs are purged after 30 days", async () => {
  const { pg, claim } = await db();
  await claim("a", "reminders", new Date(Date.now() - 31 * 86400_000).toISOString());
  await claim("a", "reminders", new Date(Date.now() - 2 * 86400_000).toISOString());
  await pg.query(PURGE_RUNS_SQL);
  assert.equal((await pg.query("select * from scheduled_runs")).rows.length, 1);
});

test("what a finished run logs: counts only, never text", () => {
  const triage = {
    ok: true,
    runs: [{ items: 3, candidates: 9, costUsd: 0.02, error: "Subject: lunch?" }],
    expired: 1,
    purged: 0,
    learned: { studies: 1, synced: 2, logged: 5, note: "from bob@example.com" },
  };
  assert.deepEqual(countsOf(triage), { runs: 1, expired: 1, purged: 0, "learned.studies": 1, "learned.synced": 2, "learned.logged": 5 });
  assert.deepEqual(countsOf({ returned: 2, cancelled: 0, failed: 0, uploadsRemoved: 1 }), { returned: 2, cancelled: 0, failed: 0, uploadsRemoved: 1 });
  assert.deepEqual(countsOf({ learned: null, deep: { a: { b: 1 } }, n: NaN }), {});
  assert.deepEqual(countsOf(null), {});
  assert.equal(formatCounts({ returned: 2, cancelled: 0 }), "returned 2, cancelled 0");
  assert.equal(formatCounts({}), "nothing to report");
  assert.equal(errorLine(new Error("connect\n  ECONNREFUSED")), "connect ECONNREFUSED");
  assert.equal(errorLine("x".repeat(500)).length, 200);
});

test("a Vercel Cron call is recorded in its slot, once, and never blocks a second delivery", async () => {
  // Hobby may call up to an hour late: the slot is still the scheduled one.
  assert.equal(cronSlot(taskNamed("reminders")!, at("2026-11-01T12:47:30Z")).toISOString(), "2026-11-01T12:00:00.000Z");
  assert.equal(cronSlot(taskNamed("autotriage")!, at("2026-11-01T17:20:00Z")).toISOString(), "2026-11-01T17:00:00.000Z");
  // The runner's every-15-minutes times aren't Vercel's.
  assert.equal(cronSlot(taskNamed("ops")!, at("2026-11-01T14:50:00Z")).toISOString(), "2026-11-01T14:30:00.000Z");
  const pg = new PGlite();
  await pg.exec(SCHEDULE_SCHEMA);
  const slot = "2026-11-01T12:00:00.000Z";
  assert.equal((await pg.query(RECORD_CRON_SQL, ["reminders", slot, "cron:a"])).rows.length, 1);
  assert.equal((await pg.query(RECORD_CRON_SQL, ["reminders", slot, "cron:b"])).rows.length, 0);
  // The one that recorded it finishes it; the second delivery's finish changes nothing.
  await pg.query(FINISH_SLOT_SQL, ["reminders", slot, "cron:b", "boom", "{}"]);
  await pg.query(FINISH_SLOT_SQL, ["reminders", slot, "cron:a", null, '{"returned":2}']);
  const r = (await pg.query<{ error: string | null; result: unknown }>("select error, result from scheduled_runs")).rows;
  assert.deepEqual(r, [{ error: null, result: { returned: 2 } }]);
});
