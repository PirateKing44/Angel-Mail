import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  CLAIM_FINISH_SQL,
  CLAIM_NEXT_SQL,
  EXPIRE_SQL,
  FAIL_SQL,
  JOBS_SCHEMA,
  LIVE_SQL,
  SETTLE_SQL,
  cleanWorkerInfo,
  isOnline,
  jobView,
  offlineMessage,
  type JobRow,
  type Worker,
} from "../lib/jobs.ts";

const OWNER = "owner@example.com";

async function db() {
  const pg = new PGlite();
  await pg.exec(`create table api_tokens (id text primary key, owner_email text not null, label text not null, token_hash text not null unique, last_used_at timestamptz);
${JOBS_SCHEMA}`);
  // Ages in seconds: how long ago it was queued, and claimed.
  const add = (id: string, o: { skill?: string; status?: string; queuedAgo?: number; claimedAgo?: number | null; tries?: number; worker?: string | null; owner?: string; account?: string } = {}) =>
    pg.query(
      `insert into ai_jobs (id, owner_email, account_email, skill, input, meta, status, tries, run_seconds, worker_id, queued_at, claimed_at, created_at)
       values ($1, $2, $3, $4, '{"prompt":"the email"}', '{"examples":2}', $5, $6, 120, $7, now() - make_interval(secs => $8), case when $9::int is null then null else now() - make_interval(secs => $9::int) end, now() - make_interval(secs => $8))`,
      [id, o.owner || OWNER, o.account || "inbox@example.com", o.skill || "draft", o.status || "waiting", o.tries || 0, o.worker ?? null, o.queuedAgo || 0, o.claimedAgo ?? null],
    );
  const claim = (worker: string, skills = ["draft", "profile", "triage"], owner = OWNER) =>
    pg.query<{ id: string; skill: string; input: { prompt: string }; tries: number }>(CLAIM_NEXT_SQL, [owner, worker, skills]).then((r) => r.rows);
  const row = (id: string) => pg.query<JobRow & { input: unknown; meta: unknown }>("select * from ai_jobs where id = $1", [id]).then((r) => r.rows[0]);
  return { pg, add, claim, row };
}

test("two workers, one job: exactly one claims it", async () => {
  const { add, claim, row } = await db();
  await add("j1");
  const results = await Promise.all([claim("mini"), claim("other"), claim("mini"), claim("other")]);
  const won = results.filter((r) => r.length === 1);
  assert.equal(won.length, 1);
  assert.equal(won[0][0].id, "j1");
  assert.equal(won[0][0].input.prompt, "the email");
  const r = await row("j1");
  assert.equal(r.status, "running");
  assert.equal(r.tries, 1);
  assert.deepEqual(await claim("other"), []);
});

test("two workers, two jobs: each gets a different one, oldest first", async () => {
  const { add, claim } = await db();
  await add("old", { queuedAgo: 30 });
  await add("new", { queuedAgo: 5 });
  const [a, b] = await Promise.all([claim("mini"), claim("other")]);
  assert.deepEqual([a[0].id, b[0].id].sort(), ["new", "old"]);
  // Serially, the first claim always takes the oldest.
  const s = await db();
  await s.add("old", { queuedAgo: 30 });
  await s.add("new", { queuedAgo: 5 });
  assert.equal((await s.claim("mini"))[0].id, "old");
});

test("a worker only gets its owner's jobs, and only skills it runs", async () => {
  const { add, claim } = await db();
  await add("theirs", { owner: "someone@else.com" });
  await add("profile", { skill: "profile" });
  assert.deepEqual(await claim("mini", ["draft"]), []);
  assert.equal((await claim("mini", ["profile"]))[0].id, "profile");
  assert.equal((await claim("theirs-worker", ["draft"], "someone@else.com"))[0].id, "theirs");
});

test("a job nobody claims in 2 minutes expires, and its mail goes", async () => {
  const { pg, add, claim, row } = await db();
  await add("late", { queuedAgo: 121 });
  assert.deepEqual(await claim("mini"), []);
  assert.equal(jobView(await row("late"), Date.now()).status, "failed");
  await pg.query(EXPIRE_SQL);
  const r = await row("late");
  assert.equal(r.status, "expired");
  assert.deepEqual(r.input, {});
  assert.deepEqual(r.meta, {});
});

test("a worker that dies mid-run: retried once, then failed", async () => {
  const { add, claim, row } = await db();
  // Claimed 200 s ago with a 120 s run: the claim has lapsed.
  await add("stuck", { status: "running", tries: 1, worker: "dead", queuedAgo: 210, claimedAgo: 200 });
  assert.equal(jobView(await row("stuck"), Date.now()).status, "waiting");
  const again = await claim("mini");
  assert.equal(again[0].id, "stuck");
  assert.equal(again[0].tries, 2);
  // Running past its time again, with both tries used: nobody gets it, and it reads as failed.
  const s = await db();
  await s.add("twice", { status: "running", tries: 2, worker: "dead", queuedAgo: 400, claimedAgo: 200 });
  assert.deepEqual(await s.claim("mini"), []);
  assert.equal(jobView(await s.row("twice"), Date.now()).status, "failed");
  // A run still inside its time is left alone.
  await s.add("busy", { status: "running", tries: 1, worker: "mini", claimedAgo: 30 });
  assert.deepEqual(await s.claim("other"), []);
  assert.equal(jobView(await s.row("busy"), Date.now()).status, "running");
});

test("only the claiming worker answers, once; settling drops the mail", async () => {
  const { pg, add, claim, row } = await db();
  await add("j1");
  await claim("mini");
  assert.equal((await pg.query(CLAIM_FINISH_SQL, ["j1", "other"])).rows.length, 0);
  const both = await Promise.all([pg.query(CLAIM_FINISH_SQL, ["j1", "mini"]), pg.query(CLAIM_FINISH_SQL, ["j1", "mini"])]);
  assert.equal(both.filter((r) => r.rows.length).length, 1);
  assert.deepEqual((both.find((r) => r.rows.length)!.rows[0] as { meta: unknown }).meta, { examples: 2 });
  assert.equal(jobView(await row("j1"), Date.now()).status, "running");
  await pg.query(SETTLE_SQL, ["j1", "done", JSON.stringify({ text: "Hi" }), null]);
  const r = await row("j1");
  assert.deepEqual(jobView(r, Date.now()), { id: "j1", skill: "draft", status: "done", result: { text: "Hi" } });
  assert.deepEqual(r.input, {});
});

test("a failure: final, or back in the queue once when worth retrying", async () => {
  const { pg, add, claim, row } = await db();
  await add("signed-out");
  await claim("mini");
  const f = (await pg.query<{ status: string }>(FAIL_SQL, ["signed-out", "mini", "Claude Code isn't signed in", false])).rows[0];
  assert.equal(f.status, "failed");
  assert.deepEqual(jobView(await row("signed-out"), Date.now()), { id: "signed-out", skill: "draft", status: "failed", error: "Claude Code isn't signed in" });

  await add("slow");
  await claim("mini");
  assert.equal((await pg.query<{ status: string }>(FAIL_SQL, ["slow", "mini", "timed out", true])).rows[0].status, "waiting");
  assert.equal((await claim("other"))[0].id, "slow");
  assert.equal((await pg.query<{ status: string }>(FAIL_SQL, ["slow", "other", "timed out", true])).rows[0].status, "failed");
  // Someone else's claim can't be failed.
  await add("x");
  await claim("mini");
  assert.equal((await pg.query(FAIL_SQL, ["x", "other", "no", false])).rows.length, 0);
});

test("one live job per skill and inbox", async () => {
  const { pg, add } = await db();
  await add("p1", { skill: "profile" });
  const live = (skill: string) => pg.query(LIVE_SQL, [OWNER, "inbox@example.com", skill]).then((r) => r.rows.length);
  assert.equal(await live("profile"), 1);
  assert.equal(await live("triage"), 0);
  await add("old", { skill: "triage", queuedAgo: 300 });
  assert.equal(await live("triage"), 0);
});

test("online: switched on and checked in within 2 minutes", () => {
  const now = Date.now();
  assert.equal(isOnline({ enabled: true, lastSeenAt: now - 60_000 }, now), true);
  assert.equal(isOnline({ enabled: true, lastSeenAt: now - 121_000 }, now), false);
  assert.equal(isOnline({ enabled: false, lastSeenAt: now }, now), false);
  assert.equal(isOnline({ enabled: true, lastSeenAt: null }, now), false);
});

test("with no worker online, the message names the worker", () => {
  const now = Date.now();
  const w = (o: Partial<Worker>): Worker => ({ id: "w", label: "Mac mini", enabled: true, info: null, createdAt: 0, lastSeenAt: null, lastJobAt: null, online: false, ...o });
  assert.match(offlineMessage([], now), /Mac app.*set up a worker/);
  assert.match(offlineMessage([w({ lastSeenAt: now - 3 * 3600_000 })], now), /“Mac mini” hasn't checked in since 3 hours ago/);
  assert.match(offlineMessage([w({ enabled: false })], now), /“Mac mini” is switched off/);
  assert.match(offlineMessage([w({})], now), /hasn't checked in yet/);
});

test("worker info keeps only what Settings shows", () => {
  const i = cleanWorkerInfo({ host: "mini\n", engine: "codex", claude: { installed: true, signedIn: true, plan: "max", email: "x@y.com" }, extra: 1 });
  assert.equal(i.host, "mini");
  assert.equal(i.engine, "codex");
  assert.deepEqual(i.claude, { installed: true, signedIn: true, plan: "max", version: "" });
  assert.equal("email" in i.claude, false);
  assert.deepEqual(cleanWorkerInfo(null).codex, { installed: false, signedIn: null, plan: "", version: "" });
});
