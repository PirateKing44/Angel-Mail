import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import { DEFAULT_REMINDER_SETTINGS } from "../lib/remind.ts";
import { CLAIM_NEXT_SQL, EXPIRE_SQL, SKILLS } from "../lib/jobs.ts";
import { RECORD_RUN_SQL, runParams } from "../lib/skillrun.ts";
import { MAX_NUDGES, MAX_REJECTS, MIN_TURN_MS, resultText, runLoop, startState, type LoopBlock, type LoopEvent, type LoopState, type Turn, type TurnAnswer } from "../lib/agentloop.ts";
import {
  CHECKPOINT_SQL,
  CLAIM_AGENT_JOB_SQL,
  EXPIRE_AGENT_SQL,
  FINISH_TOOL,
  LIVE_AGENT_SQL,
  MAX_RUN_MS,
  READ_TOOLS,
  SETTLE_AGENT_RUN_SQL,
  WAIT_MS,
  YIELD_SQL,
  acceptBatch,
  agentSystem,
  finishTool,
  runAgentStretch,
  type AgentJob,
  type AgentJobMeta,
} from "../lib/triageagent.ts";
import { TRIAGE_AGENT_INFO, TRIAGE_AGENT_REF, cleanTriageModel, estimate, isDue, resolveTriage, triageChoices, type Candidate } from "../lib/autotriage.ts";
import type { ProviderState } from "../lib/ai.ts";

const cand = (id: string, o: Partial<Candidate> = {}): Candidate => ({
  id,
  date: 1,
  from: "Jane <jane@acme.com>",
  fromEmail: "jane@acme.com",
  subject: "Hi",
  snippet: "Can we meet?",
  unread: true,
  lastFromMe: false,
  unsubscribable: false,
  starred: false,
  messages: 1,
  ...o,
});
const CANDS = [cand("t1"), cand("t2", { unsubscribable: true })];
const item = (thread_id: string, action: string, extra: Record<string, string> = {}) => ({ thread_id, action, reason: "why", when: "", label: "", body: "", ...extra });
const finishInput = (items: unknown[]) => ({ title: "Pass", rationale: "Two things", items });

let n = 0;
const use = (name: string, input: unknown): LoopBlock => ({ type: "tool_use", id: `u${++n}`, name, input }) as LoopBlock;
const say = (text: string): LoopBlock => ({ type: "text", text, citations: null }) as LoopBlock;
const turn = (content: LoopBlock[], stop = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"): TurnAnswer => ({ content, stop, input: 100, output: 20, costUsd: 0.001 });

// A fake model: plays its answers in order and keeps what it was sent.
function fakeModel(answers: (TurnAnswer | Error)[]) {
  const seen: Turn[] = [];
  return {
    seen,
    turn: async (t: Turn) => {
      seen.push({ ...t, messages: [...t.messages] });
      const a = answers.shift();
      if (!a) throw new Error("the fake model ran out of answers");
      if (a instanceof Error) throw a;
      return a;
    },
  };
}
const TOOLS = [...READ_TOOLS.map((name) => ({ name, description: name, input_schema: { type: "object", properties: {} } })), finishTool()];
const accept = (raw: unknown) => acceptBatch(raw, CANDS, DEFAULT_REMINDER_SETTINGS);

test("agent loop: reads with a tool, then the finishing call's answer goes through the triage check", async () => {
  const m = fakeModel([
    turn([say("Let me read t1"), use("get_thread", { thread_id: "t1" })]),
    turn([use(FINISH_TOOL, finishInput([item("t1", "reply", { body: "Tuesday works." }), item("nope", "done"), item("t1", "done"), item("t2", "unsubscribe")]))]),
  ]);
  const ran: string[] = [];
  const events: LoopEvent[] = [];
  const r = await runLoop({
    system: "sys",
    tools: TOOLS,
    finish: FINISH_TOOL,
    state: startState("the emails"),
    turn: m.turn,
    runTool: async (name, input) => (ran.push(`${name}:${JSON.stringify(input)}`), { messages: [{ text: "x".repeat(20_000) }] }),
    accept,
    record: (e) => void events.push(e),
    deadline: Date.now() + 600_000,
  });
  assert.equal(r.kind, "done");
  if (r.kind !== "done") return;
  // Only the candidates' threads, one item per conversation.
  assert.deepEqual(r.value.items.map((i) => [i.threadId, i.action]), [["t1", "reply"], ["t2", "unsubscribe"]]);
  assert.equal(r.value.summary, "Two things");
  assert.deepEqual(ran, ['get_thread:{"thread_id":"t1"}']);
  // The second turn saw the tool's result, cut to the cap, and the first turn exactly as it came.
  const second = m.seen[1].messages;
  assert.equal(second.length, 3);
  const res = (second[2].content as { type: string; content: string }[])[0];
  assert.equal(res.type, "tool_result");
  assert.ok(res.content.length < 12_100 && /cut/.test(res.content));
  assert.equal(r.state.steps, 2);
  assert.equal(r.state.calls, 2);
  assert.equal(r.state.input, 200);
  assert.equal(events.length, 2);
  assert.ok(events.every((e) => e.outcome === "ok" && !("text" in e)));
});

test("agent loop: no send or write tool is reachable, whatever the model names", async () => {
  // The tools the agent is given are read-only by name, and the finishing tool only proposes.
  for (const bad of ["send_approved_email", "request_send", "create_draft", "revise_draft", "triage", "set_reminder", "cancel_reminder", "propose_actions", "complete_unsubscribe", "save_profile", "draft_reply"])
    assert.ok(!(READ_TOOLS as readonly string[]).includes(bad), bad);
  const fin = finishTool();
  assert.equal(fin.name, "propose_actions");
  assert.equal(fin.strict, true);
  assert.match(fin.description, /nothing is ever sent/);
  const m = fakeModel([
    turn([use("send_approved_email", { request_id: "r1", owner_approved: true }), use("request_send", { to: ["x@y.com"] }), use("bash", { cmd: "curl" })]),
    turn([use(FINISH_TOOL, finishInput([]))]),
  ]);
  const ran: string[] = [];
  const r = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: m.turn, runTool: async (name) => (ran.push(name), {}), accept, deadline: Date.now() + 600_000 });
  assert.equal(r.kind, "done");
  assert.deepEqual(ran, []);
  const results = m.seen[1].messages[2].content as { is_error?: boolean; content: string }[];
  assert.equal(results.length, 3);
  assert.ok(results.every((x) => x.is_error && /There is no tool named/.test(x.content)));
  // Every turn offered only the given tools.
  assert.deepEqual(m.seen[0].tools.map((t) => t.name), [...READ_TOOLS, "propose_actions"]);
});

test("agent loop: bounded by steps, nudged when it stops early, and a bad answer is told back", async () => {
  // Always another tool call: stops at maxSteps.
  const loopForever = fakeModel(Array.from({ length: 10 }, () => turn([use("search_mail", { query: "x" })])));
  const r1 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: loopForever.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000, maxSteps: 4 });
  assert.equal(r1.kind, "failed");
  assert.match(r1.kind === "failed" ? r1.reason : "", /after 4 steps/);
  assert.equal(loopForever.seen.length, 4);

  // Text only: nudged, then it finishes.
  const lazy = fakeModel([turn([say("Done!")]), turn([use(FINISH_TOOL, finishInput([item("t1", "done")]))])]);
  const r2 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: lazy.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000 });
  assert.equal(r2.kind, "done");
  assert.equal(r2.state.nudges, 1);
  assert.match(String(lazy.seen[1].messages.at(-1)!.content), /Finish by calling propose_actions/);
  // Never finishing: fails after MAX_NUDGES.
  const never = fakeModel(Array.from({ length: MAX_NUDGES + 1 }, () => turn([say("hmm")])));
  const r3 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: never.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000 });
  assert.equal(r3.kind, "failed");

  // A finishing call that isn't the batch's shape: rejected with the reason, then fixed.
  const sloppy = fakeModel([turn([use(FINISH_TOOL, { title: "x", items: "all of them" })]), turn([use(FINISH_TOOL, finishInput([item("t2", "done")]))])]);
  const r4 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: sloppy.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000 });
  assert.equal(r4.kind, "done");
  assert.equal(r4.state.rejected, 1);
  const told = sloppy.seen[1].messages.at(-1)!.content as { is_error: boolean; content: string }[];
  assert.ok(told[0].is_error && /items must be a list/.test(told[0].content));
  const stubborn = fakeModel(Array.from({ length: MAX_REJECTS + 1 }, () => turn([use(FINISH_TOOL, { items: 3 })])));
  const r5 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: stubborn.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000 });
  assert.equal(r5.kind, "failed");

  // A provider error ends the run with it (a refusal counts as refused).
  const down = fakeModel([new Error("The model declined this")]);
  const events: LoopEvent[] = [];
  const r6 = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: down.turn, runTool: async () => ({}), accept, record: (e) => void events.push(e), deadline: Date.now() + 600_000 });
  assert.equal(r6.kind, "failed");
  assert.equal(events[0].outcome, "refused");
  // Cut off mid-answer: failed, not half a batch.
  const cut = fakeModel([turn([say("…")], "max_tokens")]);
  assert.equal((await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: cut.turn, runTool: async () => ({}), accept, deadline: Date.now() + 600_000 })).kind, "failed");
  assert.equal(resultText({ a: 1 }), '{"a":1}');
});

test("agent loop: a time budget per stretch; it yields its state and the next stretch resumes there", async () => {
  let clock = 1_000_000;
  const now = () => clock;
  const m = fakeModel([turn([use("get_thread", { thread_id: "t1" })]), turn([use("get_thread", { thread_id: "t2" })]), turn([use(FINISH_TOOL, finishInput([item("t1", "star")]))])]);
  // Each call takes 40 s; the stretch has 100 s, so after two calls less than MIN_TURN_MS is left.
  const timed = async (t: Turn) => {
    assert.ok(t.timeoutMs <= 100_000);
    clock += 40_000;
    return m.turn(t);
  };
  const saved: LoopState[] = [];
  const first = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: timed, runTool: async () => ({ ok: 1 }), accept, checkpoint: async (s) => (saved.push(s), true), deadline: clock + 100_000, now });
  assert.equal(first.kind, "yield");
  assert.equal(first.state.steps, 2);
  assert.equal(saved.length, 2);
  assert.ok(100_000 - 80_000 < MIN_TURN_MS);
  // The checkpoint survives JSON (it is stored sealed in the job's meta) and resumes.
  const resumed = JSON.parse(JSON.stringify(first.state)) as LoopState;
  const second = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: resumed, turn: timed, runTool: async () => ({}), accept, deadline: clock + 100_000, now });
  assert.equal(second.kind, "done");
  assert.equal(second.state.steps, 3);
  // The third call saw the whole history: user, 2 × (assistant, results), nothing lost.
  assert.equal(m.seen[2].messages.length, 5);
  // A lost claim stops the run.
  const m2 = fakeModel([turn([use("get_thread", {})]), turn([use(FINISH_TOOL, finishInput([]))])]);
  const lost = await runLoop({ system: "s", tools: TOOLS, finish: FINISH_TOOL, state: startState("u"), turn: m2.turn, runTool: async () => ({}), accept, checkpoint: async () => false, deadline: Date.now() + 600_000 });
  assert.equal(lost.kind, "failed");
  assert.equal(m2.seen.length, 1);
});

const META: AgentJobMeta = {
  candidates: CANDS,
  started: 1,
  runId: "run1",
  run: { kind: "call", provider: "anthropic", conn: "anthropic", model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", price: { inPerM: 2, outPerM: 10 } },
  label: "Claude agent (API key)",
  remind: DEFAULT_REMINDER_SETTINGS,
};
const JOB = (o: Partial<AgentJob> = {}): AgentJob => ({ id: "j1", owner: "me@x.com", account: "me@x.com", accountId: null, tries: 1, createdAt: Date.now(), input: { system: "sys", prompt: "the emails", schema: {}, model: "claude-sonnet-5-5", timeoutMs: 300_000 }, meta: META, ...o });

test("triage agent job: a stretch writes the checked batch as the proposal, or yields with its progress", async () => {
  const m = fakeModel([turn([use("search_mail", { query: "from:jane" })]), turn([use(FINISH_TOOL, finishInput([item("t1", "remind", { when: "tomorrow 8am" }), item("t9", "done")]))])]);
  const calls: string[] = [];
  const out = await runAgentStretch(JOB(), {
    turn: m.turn,
    tools: TOOLS,
    runTool: async (name) => (calls.push(`tool:${name}`), { threads: [] }),
    checkpoint: async () => (calls.push("checkpoint"), true),
    yieldJob: async () => void calls.push("yield"),
    finish: async (b, s) => {
      calls.push(`finish:${b.items.map((i) => i.threadId).join(",")}:${s.calls}`);
      assert.equal(typeof b.items[0].params.at, "number");
      return { proposalId: "p1", items: b.items.length };
    },
    fail: async () => void calls.push("fail"),
    record: async () => void calls.push("record"),
    deadline: Date.now() + 240_000,
  });
  assert.deepEqual(out, { status: "done", proposalId: "p1", items: 1 });
  assert.deepEqual(calls, ["record", "tool:search_mail", "checkpoint", "record", "finish:t1:2"]);
  // The first turn is the job's own prompt.
  assert.equal(m.seen[0].system, "sys");
  assert.deepEqual(m.seen[0].messages, [{ role: "user", content: "the emails" }]);

  // Out of time: it yields with the progress in the meta; the next stretch starts from there.
  let clock = 0;
  let kept: AgentJobMeta | null = null;
  const m2 = fakeModel([turn([use("get_thread", {})]), turn([use(FINISH_TOOL, finishInput([]))])]);
  const y = await runAgentStretch(JOB(), {
    turn: async (t) => ((clock += 50_000), m2.turn(t)),
    tools: TOOLS,
    runTool: async () => ({}),
    checkpoint: async () => true,
    yieldJob: async (meta) => void (kept = meta),
    finish: async () => ({ items: 0 }),
    fail: async () => {},
    record: async () => {},
    deadline: 60_000,
    now: () => clock,
  });
  assert.deepEqual(y, { status: "yielded", steps: 1 });
  assert.equal(kept!.progress!.steps, 1);
  const done = await runAgentStretch(JOB({ meta: kept! }), {
    turn: m2.turn,
    tools: TOOLS,
    runTool: async () => ({}),
    checkpoint: async () => true,
    yieldJob: async () => {},
    finish: async (b) => ({ items: b.items.length }),
    fail: async () => {},
    record: async () => {},
    deadline: Date.now() + 240_000,
  });
  assert.deepEqual(done, { status: "done", items: 0 });
  // A run past MAX_RUN_MS fails without a call.
  let failed = "";
  const late = await runAgentStretch(JOB({ createdAt: Date.now() - MAX_RUN_MS - 1 }), {
    turn: async () => assert.fail("no call"),
    tools: TOOLS,
    runTool: async () => ({}),
    checkpoint: async () => true,
    yieldJob: async () => {},
    finish: async () => ({ items: 0 }),
    fail: async (reason) => void (failed = reason),
    record: async () => {},
    deadline: Date.now() + 240_000,
  });
  assert.equal(late.status, "failed");
  assert.match(failed, /ran out of time/);
});

test("triage agent job on PGlite: only the server runner claims it, once; checkpoint, yield, expiry, metering", async () => {
  const pg = new PGlite();
  await migrate(pg);
  const add = (id: string, skill: string, ago = 0, o: { status?: string; tries?: number; claimedAgo?: number } = {}) =>
    pg.query(
      `insert into ai_jobs (id, owner_email, account_email, skill, input, meta, status, tries, run_seconds, queued_at, created_at, claimed_at)
       values ($1, 'me@x.com', 'me@x.com', $2, '{"prompt":"p"}', '{"runId":"run1"}', $3, $4, 300, now() - make_interval(secs => $5), now() - make_interval(secs => $5),
         case when $6::int is null then null else now() - make_interval(secs => $6::int) end)`,
      [id, skill, o.status || "waiting", o.tries || 0, ago, o.claimedAgo ?? null],
    );
  await add("w1", "triage");
  await add("a1", "triage_agent", 300);
  // A worker asking for every worker skill never gets the agent's job.
  const w = await pg.query<{ id: string }>(CLAIM_NEXT_SQL, ["me@x.com", "mini", SKILLS]);
  assert.deepEqual(w.rows.map((r) => r.id), ["w1"]);
  // The worker queue's 2-minute expiry leaves a server job alone (it has been waiting 5 minutes).
  await pg.query(EXPIRE_SQL);
  assert.equal((await pg.query<{ status: string }>("select status from ai_jobs where id = 'a1'")).rows[0].status, "waiting");
  assert.equal((await pg.query(LIVE_AGENT_SQL, ["me@x.com", "me@x.com"])).rows.length, 1);
  // Two runners at once: exactly one claims it, with the job's account.
  const [x, y] = await Promise.all([pg.query<{ id: string; account_id: string }>(CLAIM_AGENT_JOB_SQL, ["r1"]), pg.query<{ id: string; account_id: string }>(CLAIM_AGENT_JOB_SQL, ["r2"])]);
  const won = [x.rows, y.rows].filter((r) => r.length === 1);
  assert.equal(won.length, 1);
  assert.equal(won[0][0].id, "a1");
  const winner = x.rows.length ? "r1" : "r2";
  const loser = winner === "r1" ? "r2" : "r1";
  assert.equal((x.rows[0] || y.rows[0]).account_id, "default");
  // Only the claim holder saves progress or yields.
  assert.equal((await pg.query(CHECKPOINT_SQL, ["a1", loser, '{"progress":1}'])).rows.length, 0);
  assert.equal((await pg.query(CHECKPOINT_SQL, ["a1", winner, '{"progress":1}'])).rows.length, 1);
  assert.equal((await pg.query(YIELD_SQL, ["a1", winner, '{"progress":2}'])).rows.length, 1);
  const back = (await pg.query<{ status: string; tries: number; worker_id: string | null; meta: { progress: number } }>("select status, tries, worker_id, meta from ai_jobs where id = 'a1'")).rows[0];
  assert.deepEqual([back.status, back.tries, back.worker_id, back.meta.progress], ["waiting", 0, null, 2]);
  // Claimed again (the yield didn't use up the retry).
  assert.equal((await pg.query(CLAIM_AGENT_JOB_SQL, ["r3"])).rows.length, 1);
  // Expiry: a stretch nobody took within WAIT_MS, and a run older than MAX_RUN_MS.
  await add("a2", "triage_agent", WAIT_MS / 1000 + 5);
  await add("a3", "triage_agent", MAX_RUN_MS / 1000 + 5, { status: "running", tries: 2, claimedAgo: 400 });
  const gone = await pg.query<{ id: string; meta: { runId: string } }>(EXPIRE_AGENT_SQL);
  assert.deepEqual(gone.rows.map((r) => r.id).sort(), ["a2", "a3"]);
  assert.equal(gone.rows[0].meta.runId, "run1");
  // The mail goes with it.
  const a2 = (await pg.query<{ status: string; meta: unknown; input: unknown }>("select status, meta, input from ai_jobs where id = 'a2'")).rows[0];
  assert.deepEqual([a2.status, a2.meta, a2.input], ["failed", {}, {}]);
  // The run's metering row: queued at the start, settled with what the calls cost.
  await pg.query(RECORD_RUN_SQL, runParams({ id: "run1", owner_email: "me@x.com", account_email: "me@x.com", skill: "triage", engine: "api", model: "anthropic:claude-sonnet-5-5", prompt_version: "triage.agent.1", status: "queued", calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0, job_id: "a1" }));
  await pg.query(SETTLE_AGENT_RUN_SQL, ["run1", "ok", 3, 9000, 800, 0.026, "p1", 4, "proposed"]);
  const run = (await pg.query<{ status: string; calls: number; input_tokens: number; cost_usd: number; result_id: string; items: number; outcome: string }>("select * from skill_outcomes where id = 'run1'")).rows[0];
  assert.deepEqual([run.status, run.calls, run.input_tokens, run.cost_usd, run.result_id, run.items, run.outcome], ["ok", 3, 9000, 0.026, "p1", 4, "proposed"]);
  // Settled once: a second settle changes nothing.
  await pg.query(SETTLE_AGENT_RUN_SQL, ["run1", "failed", 0, 0, 0, 0, null, 0, ""]);
  assert.equal((await pg.query<{ status: string }>("select status from skill_outcomes where id = 'run1'")).rows[0].status, "ok");
});

test("auto triage menu: the Claude agent is a new choice, off unless picked; the others are unchanged", () => {
  const anthropic = { id: "anthropic", kind: "anthropic", name: "", set: true, source: "saved", last4: "abcd", base: "", model: "", price: null, info: "", checkedAt: null } as unknown as ProviderState;
  const menu = triageChoices([]).map((m) => m.id);
  assert.deepEqual(menu, ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", TRIAGE_AGENT_REF, "rules", "worker", "agent"]);
  assert.equal(cleanTriageModel(TRIAGE_AGENT_REF), TRIAGE_AGENT_REF);
  assert.equal(cleanTriageModel("claude-sonnet-5-5"), "claude-sonnet-5-5");
  assert.equal(cleanTriageModel("nonsense"), null);
  assert.equal(resolveTriage(TRIAGE_AGENT_REF, []).kind, "missing");
  const r = resolveTriage(TRIAGE_AGENT_REF, [anthropic]);
  assert.equal(r.kind === "call" && r.model, "claude-sonnet-5-5");
  // A server-side choice: due on the schedule like a model.
  assert.equal(isDue({ enabled: true, everyHours: 6, lastRunAt: null, model: TRIAGE_AGENT_REF }, Date.now()), true);
  // The estimate counts its several calls.
  assert.ok(estimate(TRIAGE_AGENT_REF, 1, 1).perRun > estimate("claude-sonnet-5-5", 1, 1).perRun * 3);
  assert.equal(TRIAGE_AGENT_INFO.label, "Claude agent (API key)");
  // Its prompt is auto triage's, with the tools in place of "answer with JSON".
  const sys = agentSystem({ name: "Sam", about: "" });
  assert.match(sys, /You triage Sam's email inbox/);
  assert.match(sys, /Finish by calling propose_actions once/);
  assert.doesNotMatch(sys, /Answer only with the JSON object/);
});
