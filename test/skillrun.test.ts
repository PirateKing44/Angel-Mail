import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { ProviderState } from "../lib/ai.ts";
import { DEFAULT_ENGINES } from "../lib/config.ts";
import { HOME_TABLE, cloudPolicy, homePolicy, type Answer, type Attempt, type Policy, type RouteTable } from "../lib/router.ts";
import { migrate } from "../lib/migrations.ts";
import {
  LINK_RUN_SQL,
  PROPOSAL_OUTCOME_SQL,
  RECORD_AGENT_RUN_SQL,
  RECORD_CALL_SQL,
  RECORD_RUN_SQL,
  MARK_REPLY_SQL,
  REPLY_OUTCOME_SQL,
  SETTLE_RUN_SQL,
  SkillCheckError,
  callParams,
  planSkill,
  runParams,
  runSkill,
  selfHostAllowance,
  type ModelCallRow,
  type SkillDef,
  type SkillHost,
  type SkillRunRow,
} from "../lib/skillrun.ts";

export const conn = (id: string, kind: ProviderState["kind"], o: Partial<ProviderState> = {}): ProviderState => ({
  id,
  kind,
  name: "",
  set: true,
  source: "saved",
  last4: "abcd",
  base: kind === "openai" ? "https://api.openai.com/v1" : "",
  model: "",
  price: null,
  info: "",
  checkedAt: null,
  checkError: null,
  ...o,
});
const ANTHROPIC = conn("anthropic", "anthropic");
const OPENROUTER = conn("openrouter", "openrouter");

// A fake server: every call and row lands in arrays the tests read.
type Fake = SkillHost & { calls: ModelCallRow[]; runs: SkillRunRow[]; asked: { ref: string; system: string; user: string }[]; jobs: { skill: string; input: unknown; meta: unknown }[]; claims: string[] };
function fakeHost(o: { states?: ProviderState[]; worker?: string | null; live?: boolean; answers?: ((a: Attempt) => Answer)[]; policy?: Policy; table?: RouteTable } = {}): Fake {
  const answers = [...(o.answers || [])];
  let n = 0;
  let clock = 1_000;
  const h: Fake = {
    calls: [],
    runs: [],
    asked: [],
    jobs: [],
    claims: [],
    ask: async (_owner, a, ask) => {
      h.asked.push({ ref: a.ref, system: ask.system, user: ask.user });
      clock += 40;
      const next = answers.shift();
      if (!next) throw new Error("no answer scripted");
      return next(a);
    },
    states: async () => o.states || [],
    onlineWorker: async () => (o.worker ? { label: o.worker } : null),
    hasLiveJob: async () => !!o.live,
    enqueue: async (_o, _a, skill, input, meta) => {
      h.jobs.push({ skill, input, meta });
      return `job${h.jobs.length}`;
    },
    ...selfHostAllowance,
    claim: async (_o, b) => {
      h.claims.push(b);
      return true;
    },
    saveCall: async (r) => void h.calls.push(r),
    saveRun: async (r) => void h.runs.push(r),
    policy: () => o.policy || homePolicy(DEFAULT_ENGINES, false),
    table: () => o.table || HOME_TABLE,
    id: () => `id${++n}`,
    now: () => clock,
  };
  return h;
}

// A toy draft-like skill. Its input carries text that must never reach a metering row.
type In = { subject: string; body: string; who: string };
const SECRET_SUBJECT = "Quarterly numbers for Juniper Holdings";
const SECRET_BODY = "Please wire the 48,000 by Friday, my cell is 555-0142";
const SECRET_WHO = "pat.secret@juniper.example";
const INPUT: In = { subject: SECRET_SUBJECT, body: SECRET_BODY, who: SECRET_WHO };
const toy: SkillDef<In, { body: string }> = {
  name: "draft",
  version: "toy.1",
  input: {
    schema: { type: "object" },
    check: (raw) => {
      const o = raw as In;
      if (typeof o?.body !== "string") throw new Error("input.body: expected text");
      return o;
    },
  },
  output: { type: "object", properties: { body: { type: "string" } }, required: ["body"] },
  prompt: (i) => ({ system: `Write as the owner to ${i.who}`, user: `${i.subject}\n${i.body}` }),
  check: (json) => {
    const b = (json as { body?: unknown })?.body;
    if (typeof b !== "string" || !b) throw new SkillCheckError("came back empty");
    return { body: b };
  },
  demo: (i) => ({ body: `demo for ${i.who}` }),
  job: { skill: "draft", model: "claude-sonnet-5-5", meta: () => ({ examples: 2 }) },
  stopAfterFailure: true,
};
const answer = (json: unknown, cost = 0.01): ((a: Attempt) => Answer) => () => ({ json, input: 1200, output: 300, costUsd: cost });
const ROWS_ALLOWED_CALL = ["id", "run_id", "owner_email", "account_email", "skill", "engine", "tier", "model", "keys", "bucket", "prompt_version", "outcome", "input_tokens", "output_tokens", "cost_usd", "latency_ms", "refunded"];
const ROWS_ALLOWED_RUN = ["id", "owner_email", "account_email", "skill", "engine", "model", "prompt_version", "status", "calls", "input_tokens", "output_tokens", "cost_usd", "latency_ms", "job_id"];

function noContent(h: Fake) {
  const text = JSON.stringify([h.calls, h.runs]);
  for (const s of [SECRET_SUBJECT, SECRET_BODY, SECRET_WHO, "Juniper", "555-0142", "48,000"]) assert.ok(!text.includes(s), `a metering row carries "${s}"`);
  for (const r of h.calls) assert.deepEqual(Object.keys(r).sort(), [...ROWS_ALLOWED_CALL].sort());
  for (const r of h.runs) assert.deepEqual(Object.keys(r).sort(), [...ROWS_ALLOWED_RUN].sort());
}

test("an answer from the owner's key: one model_calls row, one skill_outcomes row, the check's value", async () => {
  const h = fakeHost({ states: [ANTHROPIC], answers: [answer({ body: "Sounds good, Thursday works." })] });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h, account: "me@x.com" });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  assert.deepEqual(r.value, { body: "Sounds good, Thursday works." });
  assert.equal(r.engine, "api");
  assert.equal(r.ref, "anthropic:claude-sonnet-5-5");
  assert.equal(r.costUsd, 0.01);
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0].user, `${SECRET_SUBJECT}\n${SECRET_BODY}`);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(
    { run: h.calls[0].run_id, outcome: h.calls[0].outcome, model: h.calls[0].model, v: h.calls[0].prompt_version, keys: h.calls[0].keys, in: h.calls[0].input_tokens, ms: h.calls[0].latency_ms },
    { run: r.runId, outcome: "ok", model: "anthropic:claude-sonnet-5-5", v: "toy.1", keys: "own", in: 1200, ms: 40 },
  );
  assert.equal(h.runs.length, 1);
  assert.deepEqual(
    { id: h.runs[0].id, status: h.runs[0].status, engine: h.runs[0].engine, calls: h.runs[0].calls, cost: h.runs[0].cost_usd, out: h.runs[0].output_tokens, skill: h.runs[0].skill },
    { id: r.runId, status: "ok", engine: "api", calls: 1, cost: 0.01, out: 300, skill: "draft" },
  );
  noContent(h);
});

test("a schema failure moves to the next provider in the tier, and both calls are metered", async () => {
  const table: RouteTable = { version: 1, routes: { draft: { tiers: [{ tier: "premium", models: ["anthropic:claude-sonnet-5-5", "openrouter:qwen/qwen-4"] }] } } };
  const h = fakeHost({ states: [ANTHROPIC, OPENROUTER], table, answers: [answer({ body: "" }, 0.02), answer({ body: "Second writer's draft" }, 0.003)] });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  assert.equal(r.ref, "openrouter:qwen/qwen-4");
  assert.equal(r.value.body, "Second writer's draft");
  assert.deepEqual(
    h.calls.map((c) => [c.model, c.outcome]),
    [
      ["anthropic:claude-sonnet-5-5", "schema"],
      ["openrouter:qwen/qwen-4", "ok"],
    ],
  );
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].calls, 2);
  assert.equal(Math.round(h.runs[0].cost_usd * 1000), 23, "both calls cost something");
  noContent(h);
});

test("every provider failing ends with the last error, as thrown, and a failed run row", async () => {
  const boom = new Error("Claude Sonnet 5.5: 529 overloaded");
  const h = fakeHost({
    states: [ANTHROPIC],
    answers: [
      () => {
        throw boom;
      },
    ],
  });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h });
  assert.equal(r.kind, "failed");
  if (r.kind !== "failed") return;
  assert.equal(r.error, boom);
  assert.equal(h.calls[0].outcome, "error");
  assert.equal(h.runs[0].status, "failed");
  noContent(h);
});

test("a failed call is final: no move to the demo after it (as Draft for me always did)", async () => {
  const h = fakeHost({ states: [ANTHROPIC], policy: homePolicy(DEFAULT_ENGINES, true), answers: [answer({ body: "" })] });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h });
  assert.equal(r.kind, "failed");
  if (r.kind !== "failed") return;
  assert.ok(r.error instanceof SkillCheckError);
  // Without stopAfterFailure the demo would take over.
  const h2 = fakeHost({ states: [ANTHROPIC], policy: homePolicy(DEFAULT_ENGINES, true), answers: [answer({ body: "" })] });
  const r2 = await runSkill({ ...toy, stopAfterFailure: false }, "me@x.com", INPUT, { host: h2 });
  assert.equal(r2.kind, "answer");
  if (r2.kind === "answer") assert.equal(r2.engine, "demo");
});

test("a worker that is online gets the job: queued with the skill's prompt, schema and model; the run row waits", async () => {
  const h = fakeHost({ states: [ANTHROPIC], worker: "Mac mini" });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h, account: "me@x.com" });
  assert.deepEqual(r, { kind: "queued", runId: "id1", job: "job1", worker: "Mac mini" });
  assert.equal(h.asked.length, 0, "nothing called on the key");
  assert.deepEqual(h.jobs[0], { skill: "draft", input: { system: `Write as the owner to ${SECRET_WHO}`, prompt: `${SECRET_SUBJECT}\n${SECRET_BODY}`, schema: toy.output, model: "claude-sonnet-5-5" }, meta: { examples: 2 } });
  assert.equal(h.runs.length, 1);
  assert.deepEqual([h.runs[0].status, h.runs[0].engine, h.runs[0].model, h.runs[0].job_id], ["queued", "worker", "Mac mini", "job1"]);
  noContent(h);
});

test("busy, refused and agent handoffs read nothing and record nothing", async () => {
  let loads = 0;
  const loader = async () => {
    loads++;
    return INPUT;
  };
  const busy = fakeHost({ worker: "Mac mini", live: true });
  assert.deepEqual(await runSkill(toy, "me@x.com", loader, { host: busy, oneLiveJob: true }), { kind: "busy", worker: "Mac mini" });
  const none = fakeHost();
  const r = await runSkill(toy, "me@x.com", loader, { host: none });
  assert.equal(r.kind, "refused");
  if (r.kind === "refused") assert.equal(r.code, "nothing");
  const missing = await runSkill(toy, "me@x.com", loader, { host: fakeHost(), choice: "google:gemini-3.8-flash" });
  assert.equal(missing.kind, "refused");
  const agent = fakeHost();
  const profileLike: SkillDef<In, { body: string }> = { ...toy, name: "profile", demo: undefined };
  const h = await runSkill(profileLike, "me@x.com", loader, { host: agent });
  assert.equal(h.kind, "handoff");
  if (h.kind === "handoff") assert.equal(h.engine, "agent");
  assert.equal(loads, 0);
  for (const x of [busy, none, agent]) assert.equal(x.runs.length + x.calls.length + x.jobs.length, 0);
});

test("the rules and the demo run here for free: one run row, no model call", async () => {
  const rulesSkill: SkillDef<In, { body: string }> = { ...toy, name: "sort", prompt: undefined, rules: (i) => ({ body: `rules for ${i.subject.length}` }) };
  const h = fakeHost({ states: [ANTHROPIC] });
  const r = await runSkill(rulesSkill, "me@x.com", INPUT, { host: h, choice: "rules" });
  assert.equal(r.kind, "answer");
  if (r.kind === "answer") assert.deepEqual([r.engine, r.value.body, r.costUsd], ["rules", `rules for ${SECRET_SUBJECT.length}`, 0]);
  // On Automatic a skill with no prompt never plans a model step, whatever the table says.
  const plan = (await planSkill(rulesSkill, "me@x.com", { host: h })).plan;
  assert.ok(plan.ok && plan.attempts.every((a) => a.engine === "rules"));
  const d = fakeHost({ policy: homePolicy(DEFAULT_ENGINES, true) });
  const demo = await runSkill(toy, "me@x.com", INPUT, { host: d });
  assert.equal(demo.kind, "answer");
  if (demo.kind === "answer") assert.equal(demo.engine, "demo");
  assert.deepEqual([h.calls.length, h.runs.length, d.runs[0].engine], [0, 1, "demo"]);
  noContent(h);
  noContent(d);
});

test("the input is checked before any prompt is built", async () => {
  const h = fakeHost({ states: [ANTHROPIC], answers: [answer({ body: "x" })] });
  await assert.rejects(runSkill(toy, "me@x.com", { subject: "s" } as unknown as In, { host: h }), /input.body/);
  assert.equal(h.asked.length, 0);
});

test("paid calls go through the one claim function; self-host grants every claim and holds no allowance", async () => {
  assert.equal(await selfHostAllowance.claim("me@x.com", "premium", {} as Attempt), true);
  assert.deepEqual(await selfHostAllowance.allowance("me@x.com"), {});
  const cloud = cloudPolicy({ ...DEFAULT_ENGINES, gateway: true, desktop: false, worker: false }, ["anthropic"]);
  const table: RouteTable = { version: 1, routes: { draft: { tiers: [{ tier: "cheap", models: ["anthropic:claude-haiku-5-5"], bucket: "cheap" }] } } };
  const h = fakeHost({ policy: cloud, table, answers: [answer({ body: "on Sterling's keys" })] });
  const r = await runSkill(toy, "me@x.com", INPUT, { host: h });
  assert.equal(r.kind, "answer");
  assert.deepEqual(h.claims, ["cheap"]);
  assert.deepEqual([h.calls[0].keys, h.calls[0].bucket, h.calls[0].engine], ["house", "cheap", "gateway"]);
});

// ── The tables, on a real database ───────────────────────────────────────────────────────────────

test("metering rows and outcomes on PGlite: decisions, edits, reply drafts, worker jobs, agent runs", async () => {
  const pg = new PGlite();
  await migrate(pg);
  const h = fakeHost({ states: [ANTHROPIC], answers: [answer({ body: "ok" })] });
  await runSkill(toy, "me@x.com", INPUT, { host: h, account: "me@x.com" });
  for (const c of h.calls) await pg.query(RECORD_CALL_SQL, callParams(c));
  for (const r of h.runs) await pg.query(RECORD_RUN_SQL, runParams(r));
  const runId = h.runs[0].id;
  // The run made proposal p1 with four items.
  await pg.query("insert into agent_proposals (id, owner_email, account_email, title) values ('p1', 'me@x.com', 'me@x.com', 't')");
  const item = (id: string, status: string, extra = "") =>
    pg.query(`insert into agent_proposal_items (id, proposal_id, thread_id, action, status${extra ? ", result, proposed" : ""}) values ($1, 'p1', $1, 'done', $2${extra})`, [id, status]);
  await item("a", "applied");
  await item("b", "dismissed");
  await item("c", "applied", `, '{"reviewId": "ps1"}'::jsonb, null`);
  await item("d", "applied", `, '{}'::jsonb, '{"action": "remind"}'::jsonb`);
  await pg.query("insert into agent_proposal_items (id, proposal_id, thread_id, action, status, decided_by) values ('e', 'p1', 'e', 'star', 'applied', 'Codex (allowed)')");
  await pg.query(LINK_RUN_SQL, [runId, "p1", 5, ""]);
  await pg.query(PROPOSAL_OUTCOME_SQL, ["p1"]);
  const read = async () => (await pg.query<Record<string, unknown>>("select approved, edited, dismissed, items, outcome, result_id from skill_outcomes where id = $1", [runId])).rows[0];
  assert.deepEqual(await read(), { approved: 3, edited: 1, dismissed: 1, items: 5, outcome: "decided", result_id: "p1" });
  // Item c's reply draft is sent after an edit; then it counts as edited too.
  // (review_diff is sealed at rest, lib/stored.ts: the flag comes from code, never from that column.)
  await pg.query("insert into pending_sends (id, owner_email, account_email, payload, status, review_diff) values ('ps1', 'me@x.com', 'me@x.com', '{}', 'sent', '\"v1.sealed\"')");
  await pg.query(MARK_REPLY_SQL, ["ps1", true]);
  await pg.query(REPLY_OUTCOME_SQL, ["ps1"]);
  assert.deepEqual((await pg.query("select result from agent_proposal_items where id = 'c'")).rows[0], { result: { reviewId: "ps1", replyEdited: true } });
  assert.deepEqual(await read(), { approved: 3, edited: 2, dismissed: 1, items: 5, outcome: "decided", result_id: "p1" });
  // Discarded instead: no longer approved.
  await pg.query("update pending_sends set status = 'discarded', review_diff = null where id = 'ps1'");
  await pg.query(REPLY_OUTCOME_SQL, ["ps1"]);
  assert.deepEqual(await read(), { approved: 2, edited: 1, dismissed: 2, items: 5, outcome: "decided", result_id: "p1" });
  // A draft that came from nowhere touches nothing.
  await pg.query(REPLY_OUTCOME_SQL, ["nobody"]);
  // A worker's queued run settles when the job answers, once.
  const w = fakeHost({ worker: "Mac mini" });
  await runSkill(toy, "me@x.com", INPUT, { host: w });
  await pg.query(RECORD_RUN_SQL, runParams({ ...w.runs[0], id: "worker-run" }));
  await pg.query(SETTLE_RUN_SQL, ["job1", "ok", null, 12, "saved"]);
  await pg.query(SETTLE_RUN_SQL, ["job1", "failed", null, 0, ""]);
  const job = (await pg.query<Record<string, unknown>>("select status, items, outcome, outcome_at is not null as at from skill_outcomes where job_id = 'job1'")).rows[0];
  assert.deepEqual(job, { status: "ok", items: 12, outcome: "saved", at: true });
  // An agent's own run over MCP.
  await pg.query(RECORD_AGENT_RUN_SQL, ["ag1", "me@x.com", "me@x.com", "profile", "Claude Code", null, 9, "saved"]);
  await pg.query(RECORD_AGENT_RUN_SQL, ["ag2", "me@x.com", "me@x.com", "triage", "Codex", "p1", 4, ""]);
  const agents = (await pg.query<Record<string, unknown>>("select id, engine, model, status, outcome, outcome_at is null as open from skill_outcomes where engine = 'agent' order by id")).rows;
  assert.deepEqual(agents, [
    { id: "ag1", engine: "agent", model: "Claude Code", status: "ok", outcome: "saved", open: false },
    { id: "ag2", engine: "agent", model: "Codex", status: "ok", outcome: "", open: true },
  ]);
  // No column in either table could hold mail text.
  const cols = (await pg.query<{ table_name: string; column_name: string }>("select table_name, column_name from information_schema.columns where table_name in ('model_calls', 'skill_outcomes')")).rows;
  for (const c of cols) assert.doesNotMatch(c.column_name, /subject|body|snippet|^text$|^prompt$|answer|error|thread|recipient|^from|^to$/, `${c.table_name}.${c.column_name}`);
  await pg.close();
});

test("a skill's units reach the claim and the refund; the host's house fallback reaches the plan", async () => {
  const cloud = cloudPolicy({ ...DEFAULT_ENGINES, gateway: true, desktop: false, worker: false }, ["anthropic"]);
  const table: RouteTable = { version: 1, routes: { draft: { tiers: [{ tier: "cheap", models: ["anthropic:claude-haiku-5-5"], bucket: "emails" }] } } };
  const units: number[] = [];
  const refunds: number[] = [];
  const counted = { ...toy, units: (i: In) => i.body.length };
  const h = fakeHost({ policy: cloud, table, answers: [answer({ body: "" }), answer({ body: "ok" })] });
  h.claim = async (_o, _b, _a, u) => (units.push(u ?? 1), true);
  h.refund = async (_o, _b, _a, u) => void refunds.push(u ?? 1);
  const r = await runSkill(counted, "me@x.com", { ...INPUT, body: "four" }, { host: h });
  assert.equal(r.kind, "failed");
  assert.deepEqual([units, refunds], [[4], [4]]);
  // An owner with a key of their own: no house attempt unless the host says they allowed it.
  const own = fakeHost({ states: [OPENROUTER], policy: cloud, table });
  assert.equal((await planSkill(toy, "me@x.com", { host: own })).plan.ok, false);
  own.houseFallback = async () => true;
  const p = (await planSkill(toy, "me@x.com", { host: own })).plan;
  assert.deepEqual(p.ok && p.attempts.map((a) => a.keys), ["house"]);
});
