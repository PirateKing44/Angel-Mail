import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveModel, resolveProfile, type Ask, type ProviderState } from "../lib/ai.ts";
import { DEFAULT_ENGINES } from "../lib/config.ts";
import { HOME_TABLE, cloudPolicy, homePolicy, type Answer, type Attempt, type Policy, type RouteTable } from "../lib/router.ts";
import { DEFAULT_REMINDER_SETTINGS, parseWhen } from "../lib/remind.ts";
import { TRIAGE_SCHEMA, modelInfo, readModelItems, rulesTriage, systemPrompt, userPrompt, type Candidate, type PastItem } from "../lib/autotriage.ts";
import { IDENTITY_MODEL, IDENTITY_SCHEMA, IDENTITY_SYSTEM, cleanIdentity, type TextSample } from "../lib/identity.ts";
import { VOICE_DRAFT_SCHEMA, WORKER_MODEL, cleanDraft, demoDraft, draftMaterial, voiceSystem, type DraftAsk } from "../lib/voice.ts";
import { SkillCheckError, planSkill, runSkill, selfHostAllowance, type SkillDef, type SkillHost } from "../lib/skillrun.ts";
import { checkTriageInput, triageSkill, type TriageInput } from "../lib/skills/triage.ts";
import { sortSkill } from "../lib/skills/sort.ts";
import { voiceSkill } from "../lib/skills/voice.ts";
import { factcheckSkill } from "../lib/skills/factcheck.ts";
import { checkProfileInput, chooseProfile, profileSkill, type ProfileInput } from "../lib/skills/profile.ts";
import { DEMO_UNSURE, EMPTY_DRAFT, checkDraft, checkDraftInput, draftSkill, draftSources, type DraftInput } from "../lib/skills/draft.ts";

const conn = (id: string, kind: ProviderState["kind"], o: Partial<ProviderState> = {}): ProviderState => ({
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
const GOOGLE = conn("google", "google");
const OPENROUTER = conn("openrouter", "openrouter", { model: "x-ai/grok-4" });

// A server with fixed answers that keeps what each call was asked.
function host(o: { states?: ProviderState[]; worker?: string | null; demo?: boolean; json?: unknown[]; policy?: Policy; table?: RouteTable; houseFallback?: boolean } = {}) {
  const json = [...(o.json || [])];
  const asks: { a: Attempt; ask: Ask }[] = [];
  const jobs: unknown[] = [];
  let n = 0;
  const h: SkillHost = {
    ask: async (_owner, a, ask) => {
      asks.push({ a, ask });
      return { json: json.shift(), input: 900, output: 120, costUsd: 0.004 } satisfies Answer;
    },
    states: async () => o.states || [],
    onlineWorker: async () => (o.worker ? { label: o.worker } : null),
    hasLiveJob: async () => false,
    enqueue: async (_o, _a, skill, input, meta) => {
      jobs.push({ skill, input, meta });
      return "job1";
    },
    ...selfHostAllowance,
    saveCall: async () => {},
    saveRun: async () => {},
    policy: async () => o.policy || homePolicy(DEFAULT_ENGINES, !!o.demo),
    table: async () => o.table || HOME_TABLE,
    houseFallback: async () => !!o.houseFallback,
    id: () => `r${++n}`,
  };
  return { h, asks, jobs };
}
const first = async <I, O>(skill: SkillDef<I, O>, choice: string, states: ProviderState[], worker: string | null, demo = false) => {
  const r = await planSkill(skill, "me@x.com", { host: host({ states, worker, demo }).h, choice });
  return r.plan.ok ? r.plan.attempts[0] : { refused: r.plan.code, reason: r.plan.reason };
};

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────

const NOW = Date.UTC(2026, 10, 2, 14, 0);
const cand = (id: string, o: Partial<Candidate> = {}): Candidate => ({
  id,
  date: NOW - 3600_000,
  from: "Dana Park <dana@studio.example>",
  fromEmail: "dana@studio.example",
  subject: "Logo round two",
  snippet: "Can you look at these by Thursday?",
  unread: true,
  lastFromMe: false,
  unsubscribable: false,
  starred: false,
  messages: 2,
  text: "Hi! Can you look at these by Thursday?",
  ...o,
});
const CANDIDATES = [
  cand("t1"),
  cand("t2", { from: "Shop <news@shop.example>", fromEmail: "news@shop.example", subject: "50% off", label: "marketing", unsubscribable: true, text: "Sale" }),
  cand("t3", { lastFromMe: true, subject: "Invoice", text: "Sent the invoice." }),
];
const PAST: PastItem[] = [{ action: "done", proposedAction: null, status: "applied", decidedBy: "Alex", fromEmail: "news@shop.example", from: "Shop", subject: "Sale" }];
const TRIAGE_IN: TriageInput = {
  account: "me@studio.example",
  candidates: CANDIDATES,
  notes: ["news@shop.example: Done (archive) approved 3×"],
  past: PAST,
  persona: { name: "Robin", about: "runs a design studio", context: "Clients: Dana" },
  now: NOW,
  remind: DEFAULT_REMINDER_SETTINGS,
};
const TRIAGE_JSON = {
  items: [
    { thread_id: "t1", action: "reply", reason: "Asks for a review by Thursday", when: "", label: "", body: "Hi Dana, will do by Thursday." },
    { thread_id: "t2", action: "unsubscribe", reason: "Marketing you always archive", when: "", label: "", body: "" },
    { thread_id: "t3", action: "remind", reason: "Waiting on payment", when: "tomorrow 8am", label: "", body: "" },
    { thread_id: "nope", action: "done", reason: "not a candidate", when: "", label: "", body: "" },
  ],
  summary: "Three things",
};

const SAMPLE: TextSample = { date: NOW - 86400_000, fromMe: true, from: "me@studio.example", fromName: "Robin", to: ["dana@studio.example"], subject: "Re: Logo", text: "Looks great, ship it.\n\nRobin" };
const ASK: DraftAsk = { mode: "reply", to: [{ name: "Dana Park", email: "dana@studio.example" }], subject: "Re: Logo round two", notes: "say yes", thread: [{ from: "Dana Park <dana@studio.example>", fromMe: false, date: NOW - 3600_000, text: "Can you look by Thursday?" }] };
const DRAFT_IN: DraftInput = {
  ask: ASK,
  examples: [SAMPLE],
  person: "dana@studio.example",
  now: NOW,
  writer: { name: "Robin", about: "runs a design studio", context: "Clients: Dana", style: "Short, warm", facts: ["Calendar: cal.example/robin"], voice: "I keep it brief." },
  usedVoice: true,
};
const PROFILE_IN: ProfileInput = { material: "Mailbox owner: Robin <me@studio.example>.\n\nEmails…", known: ["dana@studio.example"], emailsRead: 42 };
const PROFILE_JSON = {
  about: "runs a design studio.",
  summary: "Robin runs a studio.",
  work: { role: "Founder", organization: "Studio", business: "Brands", industry: "Design" },
  people: [
    { email: "dana@studio.example", name: "Dana", relationship: "client", note: "logo" },
    { email: "stranger@else.example", name: "X", relationship: "client", note: "not in the material" },
  ],
  topics: ["Logo"],
  facts: [{ fact: "Rate: $150/h", status: "unconfirmed" }, { fact: "card number 4111111111111111", status: "unconfirmed" }],
  style: "Short.",
  languages: ["English"],
  timezone: "America/Denver",
};

// ── Inputs and checks ────────────────────────────────────────────────────────────────────────────

test("each skill's input check takes its typed input and names the field that's wrong", () => {
  assert.equal(checkTriageInput(TRIAGE_IN), TRIAGE_IN);
  assert.throws(() => checkTriageInput({ ...TRIAGE_IN, candidates: [{ ...cand("x"), date: "yesterday" }] }), /candidates\[0\]\.date/);
  assert.throws(() => checkTriageInput({ ...TRIAGE_IN, persona: { name: "Robin" } }), /persona\.about/);
  assert.equal(checkProfileInput(PROFILE_IN), PROFILE_IN);
  assert.throws(() => checkProfileInput({ ...PROFILE_IN, known: "dana" }), /known/);
  assert.equal(checkDraftInput(DRAFT_IN), DRAFT_IN);
  assert.throws(() => checkDraftInput({ ...DRAFT_IN, ask: { ...ASK, mode: "shout" } }), /mode/);
  assert.throws(() => checkDraftInput({ ...DRAFT_IN, writer: { ...DRAFT_IN.writer, facts: [1] } }), /facts/);
  assert.throws(() => checkDraftInput({ ...DRAFT_IN, writer: { ...DRAFT_IN.writer, kind: 3 } }), /kind/);
  assert.equal(checkDraftInput({ ...DRAFT_IN, account: "me@studio.example", writer: { ...DRAFT_IN.writer, kind: "How Robin writes to clients" } }).account, "me@studio.example");
  for (const s of [sortSkill, triageSkill, profileSkill, draftSkill, voiceSkill, factcheckSkill] as SkillDef<unknown, unknown>[]) {
    assert.equal((s.input.schema as { type: string }).type, "object", s.name);
    assert.ok(s.version, s.name);
    assert.equal((s.output as { type: string }).type, "object", s.name);
  }
});

test("each skill's check is today's: readModelItems, cleanIdentity, cleanDraft then the draft checks (an empty draft fails)", () => {
  const remind = (w: string) => {
    const o = parseWhen(w, Date.now(), DEFAULT_REMINDER_SETTINGS);
    return o ? o.at : undefined;
  };
  const old = readModelItems(TRIAGE_JSON, CANDIDATES, remind);
  const got = triageSkill.check(TRIAGE_JSON, TRIAGE_IN);
  assert.deepEqual(got, { items: old.items, summary: old.summary });
  assert.equal(got.items.length, 3, "the unknown thread is dropped");
  assert.deepEqual(sortSkill.check(TRIAGE_JSON, TRIAGE_IN), got);
  const known = new Set(PROFILE_IN.known);
  assert.deepEqual(profileSkill.check(PROFILE_JSON, PROFILE_IN), cleanIdentity(PROFILE_JSON, known));
  assert.deepEqual(cleanIdentity(profileSkill.check(PROFILE_JSON, PROFILE_IN), known), cleanIdentity(PROFILE_JSON, known), "saveIdentity cleaning it again changes nothing");
  const raw = { body: "Subject: hi\nHi Dana,\n\nYes.\n\nOn Mon, Dana wrote:\n> old", unsure: ["Thursday?"] };
  // A clean draft passes the format check unchanged; without sources there is no fact check.
  assert.deepEqual(checkDraft(raw), { ...cleanDraft(raw), open: [] });
  const again = checkDraft(raw);
  assert.deepEqual(checkDraft({ body: again.body, unsure: again.unsure }), again, "checking it again changes nothing");
  assert.throws(() => checkDraft({ body: "  " }), (e: unknown) => e instanceof SkillCheckError && e.message === EMPTY_DRAFT && e.status === 502);
});

// ── Same outputs as the old functions, for fixed inputs ──────────────────────────────────────────

test("triage through runSkill asks what runOne asked and keeps what it kept", async () => {
  const { h, asks } = host({ states: [ANTHROPIC], json: [TRIAGE_JSON] });
  const r = await runSkill(triageSkill, "me@x.com", TRIAGE_IN, { host: h, choice: "claude-sonnet-5-5" });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  assert.deepEqual(asks[0].ask, { system: systemPrompt(TRIAGE_IN.persona), user: userPrompt(TRIAGE_IN.account, CANDIDATES, TRIAGE_IN.notes, NOW, "Robin"), schema: TRIAGE_SCHEMA });
  assert.equal(asks[0].a.run?.model, "claude-sonnet-5-5");
  const old = readModelItems(TRIAGE_JSON, CANDIDATES, (w) => parseWhen(w, Date.now(), DEFAULT_REMINDER_SETTINGS)?.at);
  assert.deepEqual(r.value, { items: old.items, summary: old.summary });
  const run = resolveModel("claude-sonnet-5-5", [ANTHROPIC]);
  assert.deepEqual([r.input, r.output, r.costUsd, r.label], [900, 120, 0.004, run.kind === "call" ? run.label : "?"]);
});

test("triage on a worker queues the same job runOne queued", async () => {
  const { h, jobs } = host({ worker: "Mac mini" });
  const r = await runSkill(triageSkill, "me@x.com", TRIAGE_IN, { host: h, account: "me@studio.example", choice: "worker", oneLiveJob: true });
  assert.equal(r.kind, "queued");
  assert.deepEqual(jobs[0], {
    skill: "triage",
    input: { system: systemPrompt(TRIAGE_IN.persona), prompt: userPrompt(TRIAGE_IN.account, CANDIDATES, TRIAGE_IN.notes, NOW, "Robin"), schema: TRIAGE_SCHEMA, model: "claude-sonnet-5-5" },
    meta: { candidates: CANDIDATES, started: NOW },
  });
});

test("sort is the built-in rules, exactly", async () => {
  const { h, asks } = host({ states: [ANTHROPIC] });
  const r = await runSkill(sortSkill, "me@x.com", TRIAGE_IN, { host: h, choice: "rules" });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  const old = rulesTriage(CANDIDATES, PAST);
  // rulesTriage's remind item is "tomorrow at 8" from now: compare without the clock.
  const strip = (x: typeof old) => ({ ...x, items: x.items.map((i) => ({ ...i, params: { ...i.params, at: i.params.at ? 1 : undefined } })) });
  assert.deepEqual(strip(r.value), strip(old));
  assert.deepEqual(r.value.items.map((i) => i.action), ["reply", "unsubscribe", "remind"]);
  assert.equal(r.costUsd, 0);
  assert.equal(asks.length, 0);
});

test("profile through runSkill asks what writeIdentity asked, or queues its job", async () => {
  const { h, asks } = host({ states: [ANTHROPIC], json: [PROFILE_JSON] });
  const r = await runSkill(profileSkill, "me@x.com", PROFILE_IN, { host: h, choice: "auto" });
  assert.equal(r.kind, "answer");
  if (r.kind !== "answer") return;
  assert.deepEqual(asks[0].ask, { system: IDENTITY_SYSTEM, user: PROFILE_IN.material, effort: "medium", schema: IDENTITY_SCHEMA });
  assert.deepEqual(r.value, cleanIdentity(PROFILE_JSON, new Set(PROFILE_IN.known)));
  const w = host({ worker: "Mac mini" });
  const q = await runSkill(profileSkill, "me@x.com", PROFILE_IN, { host: w.h, choice: "auto" });
  assert.equal(q.kind, "queued");
  assert.deepEqual(w.jobs[0], { skill: "profile", input: { system: IDENTITY_SYSTEM, prompt: PROFILE_IN.material, schema: IDENTITY_SCHEMA, model: IDENTITY_MODEL }, meta: { emailsRead: 42, known: PROFILE_IN.known } });
});

test("draft through runSkill asks what draftInVoice asked; the worker job and the demo are the same", async () => {
  const { h, asks } = host({ states: [ANTHROPIC], json: [{ body: "Hi Dana,\n\nYes, Thursday works.\n\nRobin", unsure: [] }] });
  const r = await runSkill(draftSkill, "me@x.com", DRAFT_IN, { host: h });
  assert.equal(r.kind, "answer");
  assert.deepEqual(asks[0].ask, { system: voiceSystem(DRAFT_IN.writer), user: draftMaterial(ASK, [SAMPLE], DRAFT_IN.person, NOW), maxTokens: 4000, schema: VOICE_DRAFT_SCHEMA });
  const w = host({ worker: "Mac mini", states: [ANTHROPIC] });
  await runSkill(draftSkill, "me@x.com", DRAFT_IN, { host: w.h });
  assert.deepEqual(w.jobs[0], { skill: "draft", input: { system: voiceSystem(DRAFT_IN.writer), prompt: draftMaterial(ASK, [SAMPLE], DRAFT_IN.person, NOW), schema: VOICE_DRAFT_SCHEMA, model: WORKER_MODEL }, meta: { examples: 1, usedVoice: true, check: draftSources(DRAFT_IN), name: "Robin" } });
  const d = await runSkill(draftSkill, "me@x.com", DRAFT_IN, { host: host({ demo: true }).h });
  assert.equal(d.kind, "answer");
  if (d.kind === "answer") assert.deepEqual([d.engine, d.value], ["demo", { body: demoDraft(ASK, "Robin"), unsure: [DEMO_UNSURE], open: [] }]);
});

// ── Same engine and model as before, for every setup ─────────────────────────────────────────────

const STATE_SETS: ProviderState[][] = [[], [ANTHROPIC], [GOOGLE], [OPENROUTER], [ANTHROPIC, GOOGLE], [ANTHROPIC, OPENROUTER, GOOGLE]];

test("profile: the plan's first step is what profileWriter picked (key before worker, as today)", async () => {
  // profileWriter before M2.4, transcribed: the model, else an online worker, else nobody (an agent).
  const old = (choice: string, states: ProviderState[], worker: string | null) => {
    const run = resolveProfile(choice, states);
    if (run.kind === "call") return { engine: "api", model: run.model };
    if ((run.kind === "worker" || run.kind === "agent") && worker) return { engine: "worker", model: "" };
    return { engine: "agent", model: "" };
  };
  const choices = ["auto", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "google:gemini-3.8-flash", "openrouter:", "worker", "agent", "rules"];
  let n = 0;
  for (const choice of choices)
    for (const states of STATE_SETS)
      for (const worker of [null, "Mac mini"]) {
        const want = old(choice, states, worker);
        const got = await first(profileSkill, choice, states, worker);
        const at = "engine" in got ? { engine: got.engine, model: got.model || "" } : { engine: "agent", model: "" };
        assert.deepEqual(at, want, `${choice} / ${states.map((s) => s.id).join("+") || "no keys"} / ${worker || "no worker"}`);
        assert.deepEqual(chooseProfile(choice, states, worker).choice === "worker", want.engine === "worker");
        n++;
      }
  assert.equal(n, 108);
});

// A hosted edition's table, as far as this test needs one.
const PLAN_TABLE: RouteTable = { version: 1, routes: { profile: { tiers: [{ tier: "premium", models: ["anthropic:claude-sonnet-5-5"] }], fallback: "agent" } } };

test("profile on the cloud: Automatic falls through to the plan's models; own key first, N5 kept", async () => {
  // A hosted edition's routing: the gateway on, with keys of its own.
  const CLOUD = cloudPolicy({ ...DEFAULT_ENGINES, gateway: true }, ["anthropic", "openai", "vertex"]);
  const plan = async (choice: string, states: ProviderState[], o: { worker?: string; houseFallback?: boolean; policy?: Policy } = {}) => {
    const r = await planSkill(profileSkill, "me@x.com", { host: host({ states, worker: o.worker, houseFallback: o.houseFallback, policy: o.policy || CLOUD, table: PLAN_TABLE }).h, choice });
    return r.plan.ok ? r.plan.attempts.map((a) => `${a.engine}${a.keys ? `:${a.keys}` : ""}`) : [`refused:${r.plan.code}`];
  };
  // No key, no worker: the plan's models write it (profileWriter: something other than an agent), the agent last.
  assert.deepEqual(await plan("auto", []), ["gateway:house", "agent"]);
  // The owner's own Anthropic key first; the plan's models after it only when they allow it (N5).
  assert.deepEqual(await plan("auto", [ANTHROPIC]), ["api:own", "agent"]);
  assert.deepEqual(await plan("auto", [ANTHROPIC], { houseFallback: true }), ["api:own", "gateway:house", "agent"]);
  // A key that can't write the profile (Gemini) holds the plan's models back unless allowed.
  assert.deepEqual(await plan("auto", [GOOGLE]), ["agent"]);
  assert.deepEqual(await plan("auto", [GOOGLE], { houseFallback: true }), ["gateway:house", "agent"]);
  // A worker that is online still goes before the plan's models when there is no key.
  assert.deepEqual(await plan("auto", [], { worker: "Mac mini" }), ["worker"]);
  // A pick of its own runs alone, as before.
  assert.deepEqual(await plan("agent", []), ["agent"]);
  // Self-host never reaches a gateway: no house keys, the gateway off.
  assert.deepEqual(await plan("auto", [], { policy: homePolicy(DEFAULT_ENGINES, false) }), ["agent"]);
  assert.deepEqual(chooseProfile("auto", [], null), { choice: "auto", worker: null });
  assert.deepEqual(chooseProfile("rules", [], null), { choice: "agent", worker: null });
});

test("auto triage: each inbox setting runs on the same engine and model as runOne did", async () => {
  // runOne before M2.4, transcribed: agent → rules; the model's resolution decides.
  const old = (setting: string, states: ProviderState[], worker: string | null) => {
    const model = setting === "agent" ? "rules" : setting;
    const run = resolveModel(model, states);
    if (run.kind === "missing") return { engine: "refused", model: "", reason: run.reason, label: modelInfo(model).label };
    if (run.kind === "worker") return worker ? { engine: "worker", model: "", label: modelInfo(model).label } : { engine: "refused", model: "", label: modelInfo(model).label };
    if (run.kind === "call") return { engine: "api", model: run.model, label: run.label };
    return { engine: "rules", model: "", label: modelInfo(model).label };
  };
  const settings = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "google:gemini-3.8-flash", "openrouter:", "openrouter:meta/llama-5", "rules", "agent", "worker"];
  for (const setting of settings)
    for (const states of STATE_SETS)
      for (const worker of [null, "Mac mini"]) {
        const want = old(setting, states, worker);
        const model = setting === "agent" ? "rules" : setting;
        const skill = model === "rules" ? sortSkill : triageSkill;
        const got = await first(skill, model, states, worker);
        const at = "engine" in got ? { engine: got.engine, model: got.model || "" } : { engine: "refused", model: "" };
        const label = "engine" in got && got.run ? got.run.label : modelInfo(model).label;
        assert.deepEqual({ ...at, label }, { engine: want.engine, model: want.model, label: want.label }, `${setting} / ${states.map((s) => s.id).join("+") || "no keys"} / ${worker || "no worker"}`);
        if (want.reason) assert.equal("reason" in got && got.reason, want.reason, "the same reason before any mail is read");
      }
});

test("Draft for me: the plan's first step is the router's, as M2.2 left it", async () => {
  const old = (choice: string, states: ProviderState[], worker: string | null, demo: boolean) => {
    if (choice === "auto") {
      if (worker) return "worker";
      if (states.some((s) => s.id === "anthropic" && s.set)) return "api:claude-sonnet-5-5";
      return demo ? "demo" : "refused";
    }
    const run = resolveModel(choice, states);
    return run.kind === "call" ? `api:${run.model}` : "refused";
  };
  for (const choice of ["auto", "claude-opus-5-5", "google:gemini-3.8-flash", "openrouter:"])
    for (const states of STATE_SETS)
      for (const worker of [null, "Mac mini"])
        for (const demo of [false, true]) {
          const got = await first(draftSkill, choice, states, choice === "auto" ? worker : null, demo);
          const at = "engine" in got ? (got.engine === "api" ? `api:${got.model}` : got.engine) : "refused";
          assert.equal(at, old(choice, states, choice === "auto" ? worker : null, demo), `${choice} / ${states.map((s) => s.id).join("+")} / ${worker} / ${demo}`);
        }
});
