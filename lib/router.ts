// The router (docs/ROADMAP.md 5.2, docs/MODELS-AND-ROUTING.md 4): for one skill run, which engine,
// provider and model to try and in what order, or why nothing can run it, said before any mail is
// read. Pure, tested with the skills that run on it (test/skillrun.test.ts, test/skills.test.ts). Built from the bake-off prototype (BAKEOFF router.mjs)
// with the three fixes its stress test found:
// 1. A schema failure is treated like a 5xx: the next provider in the same tier, then the next tier.
// 2. The plan is built from the live allowance, and a premium tier that is spent or fails falls back
//    down to the cheap writer.
// 3. The allowance is claimed with one conditional update before each paid call (N8), and given back
//    when the call fails if the plan says so.
// `runPlan` walks a plan through the caller's askModel (lib/llm.ts stays the one model call path) and
// the caller's claim, refund and record callbacks; the metering tables come in M2.3.
import { isOpenAi, modelLabel, resolveModel, refOf, type Ask, type ProviderState, type Resolved } from "./ai.ts";
import type { Engine } from "./config.ts";

export type RouteSkill = "sort" | "triage" | "profile" | "voice" | "draft" | "factcheck" | "summary" | "extract";
// Tiers, cheapest first. "free" is code or the owner's own plan (rules, a worker, an agent, the Mac app).
export type Tier = "free" | "cheap" | "premium" | "best";
// What a paid call on Sterling's keys uses up (docs/ROADMAP.md 3.2): AI-handled emails, cheap drafts
// (the fair-use cap) and premium drafts.
export type Bucket = "emails" | "cheap" | "premium";
// Signals code found before any call that open a higher tier (MODELS 4.2).
export type Signal = "vip" | "money_or_dates" | "long_thread" | "fact_check_failed" | "model_unsure" | "best_quality";
// The demo mailbox's stand-in (N9) is one more engine, for Draft for me only.
export type RouteEngine = Engine | "demo";
export const AUTO = "auto"; // the owner left the skill on Automatic (DRAFT_DEFAULT, PROFILE_DEFAULT)

// Where a model runs, and whether that host keeps what it is sent. The cloud only calls hosts with
// zero data retention (N5); Ollama is this computer, so only a self-hosted server may use it.
export type Host = "anthropic" | "openai" | "google" | "vertex" | "openrouter" | "fireworks" | "ollama" | "custom";
export const HOSTS: Record<Host, { zdr: boolean; local?: true; note: string }> = {
  anthropic: { zdr: true, note: "Anthropic API (zero data retention by agreement, ROADMAP G.4)" },
  openai: { zdr: true, note: "api.openai.com (zero data retention by agreement, ROADMAP G.4)" },
  google: { zdr: false, note: "the Gemini Developer API keeps prompts; the cloud uses Vertex" },
  vertex: { zdr: true, note: "Gemini on Vertex AI" },
  openrouter: { zdr: true, note: "every request carries zdr and data_collection: deny (OPENROUTER_ROUTING)" },
  fireworks: { zdr: true, note: "open models on Fireworks" },
  ollama: { zdr: false, local: true, note: "Ollama on this computer" },
  custom: { zdr: false, note: "an OpenAI-compatible endpoint whose retention isn't known" },
};
const HOST_NAMES: Record<Host, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "The Gemini API",
  vertex: "Vertex AI",
  openrouter: "OpenRouter",
  fireworks: "Fireworks",
  ollama: "Ollama",
  custom: "This endpoint",
};

// Which engines each skill can run on (ROADMAP 5.3).
export const SKILL_ENGINES: Record<RouteSkill, readonly RouteEngine[]> = {
  sort: ["rules", "api", "gateway"],
  triage: ["rules", "api", "gateway", "worker", "agent"],
  profile: ["api", "gateway", "worker", "agent"],
  voice: ["api", "gateway", "worker", "agent"],
  draft: ["desktop", "worker", "api", "gateway", "demo"],
  // The draft check's yes-or-no pass over promises code couldn't settle (M2.5): a model or nothing.
  factcheck: ["api", "gateway"],
  summary: ["api", "gateway"],
  extract: ["api", "gateway"],
};

// ---- Routing tables ----

// A bandit arm: one writer the top tier can lead with. Inactive arms are never used.
export type Arm = { ref: string; active: boolean; note?: string };
// One tier. Models are "host:model" refs. The highest tier whose `when` matches a signal is where a
// run starts; when it is exhausted the run climbs only into tiers marked `climb` and otherwise falls
// back down, nearest first (fix 2). `bucket` is what a call on Sterling's keys uses up.
export type TierSpec = { tier: Tier; models: string[]; when?: Signal[]; climb?: boolean; bucket?: Bucket; arms?: Arm[] };
// `rulesFirst`: the rules always go first (sorting). `fallback`: the free engine that takes over when
// no model can (the rules sort; an agent picks the work up over MCP later). `start`: the tier a run
// starts in when no signal names a higher one (default the first), so the tiers below it are only
// fallbacks (drafts start on the premium writer, since 2026-11-17).
export type RouteSpec = { tiers: TierSpec[]; rulesFirst?: boolean; fallback?: "rules" | "agent"; start?: Tier };
export type RouteTable = { version: number; routes: Partial<Record<RouteSkill, RouteSpec>> };

// A self-hosted server, and the hosted one (offering A). Draft for me on Automatic is exactly today's
// order: a worker, then Claude Sonnet 5.5 on the owner's Anthropic key, then the demo (lib/voicedraft.ts
// draftInVoice reads its plan from here). The other skills aren't routed through it yet (M2.3, M2.4).
const SONNET = "anthropic:claude-sonnet-5-5";
const HAIKU = "anthropic:claude-haiku-5-5";
export const HOME_TABLE: RouteTable = {
  version: 1,
  routes: {
    sort: { rulesFirst: true, tiers: [{ tier: "cheap", models: [HAIKU] }], fallback: "rules" },
    triage: { tiers: [{ tier: "premium", models: [SONNET] }], fallback: "rules" },
    profile: { tiers: [{ tier: "premium", models: [SONNET] }], fallback: "agent" },
    voice: { tiers: [{ tier: "premium", models: [SONNET] }], fallback: "agent" },
    draft: { tiers: [{ tier: "premium", models: [SONNET] }] },
    factcheck: { tiers: [{ tier: "cheap", models: [HAIKU] }] },
    summary: { tiers: [{ tier: "cheap", models: [HAIKU] }] },
    extract: { tiers: [{ tier: "cheap", models: [HAIKU] }] },
  },
};

// ---- Allowance ----

// What is left this month per bucket on Sterling's keys, as last read. Planning drops a tier whose
// bucket is spent; the claim before each call is what actually holds the line (N8).
export type Allowance = Partial<Record<Bucket, number>>;
// Cheap drafts are capped at 10x the premium allowance, so a looping agent can't run up the bill (3.2).
export const FAIR_USE_FACTOR = 10;
export const fairUseCap = (premiumAllowance: number) => premiumAllowance * FAIR_USE_FACTOR;

// ---- Bandit ----

// This person's results per arm: `reward` sums one score in [0, 1] per draft (sent as is 1, edited
// less, discarded 0; the caller takes any cost penalty off). Global counts can be passed as a start.
export type ArmStats = Record<string, { n: number; reward: number }>;
export const EXPLORE = 0.1; // how often a random active arm leads instead of the best one
export const MIN_RESULTS = 50; // another arm takes the lead from the default only with this many results
const PRIOR_N = 20; // every arm's mean starts as if it had 20 results at 0.5
// The arm that leads the tier: the best smoothed mean among the default (the first arm) and the arms
// with enough results; the default on a tie. With a seeded `rand` it explores now and then; without
// one it never does, so the pick is the same every time.
export function pickArm(arms: Arm[], stats: ArmStats = {}, rand?: () => number): string | null {
  const live = arms.filter((a) => a.active);
  if (!live.length) return null;
  if (rand && rand() < EXPLORE) return live[Math.min(live.length - 1, Math.floor(rand() * live.length))].ref;
  const score = (ref: string) => ((stats[ref]?.reward || 0) + PRIOR_N * 0.5) / ((stats[ref]?.n || 0) + PRIOR_N);
  let best = live[0];
  for (const a of live.slice(1)) if ((stats[a.ref]?.n || 0) >= MIN_RESULTS && score(a.ref) > score(best.ref)) best = a;
  return best.ref;
}

// Mulberry32: a small seeded generator, for tests and for repeatable picks.
export function seeded(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Planning ----

// Rules the deployment sets (config, not code paths): which engines are on, the cloud's ZDR rule,
// whose keys the gateway holds, whether a failed paid call gives the allowance back, the demo.
export type Policy = {
  engines: Record<Engine, boolean>; // config().ai.engines
  requireZdr: boolean; // the cloud: only hosts that keep nothing (N5)
  allowLocal: boolean; // Ollama on this computer: a self-hosted server only
  houseKeys: Host[]; // hosts Sterling's gateway holds keys for; none on a self-hosted server
  refundFailed: boolean; // a paid call that fails gives its claim back
  demo: boolean; // the demo mailbox (N9): Draft for me's stand-in
};
export const homePolicy = (engines: Record<Engine, boolean>, demo: boolean): Policy => ({ engines, requireZdr: false, allowLocal: true, houseKeys: [], refundFailed: true, demo });
export const cloudPolicy = (engines: Record<Engine, boolean>, houseKeys: Host[]): Policy => ({ engines, requireZdr: true, allowLocal: false, houseKeys, refundFailed: true, demo: false });

// What a skill run plans with, per owner (lib/edition.ts Edition.gateway.routing; lib/skillhost.ts
// asks for it): the policy, the routing table, whether the owner said Sterling's keys may cover for
// their own (N5: off unless they turned it on), and whether a provider's env key (ANTHROPIC_API_KEY,
// OPENAI_API_KEY) counts as the owner's own (a self-hosted server: yes; the cloud: never, those
// would be the operator's keys handed to every account).
export type Routing = { policy: Policy; table: RouteTable; houseFallback: boolean; envKeys: boolean };
// The server's own settings the routing starts from (config().ai.engines, the demo mailbox).
export type HomeRouting = { engines: Record<Engine, boolean>; demo: boolean };
// A self-hosted server, and the owner's own (offering A): today's policy and HOME_TABLE, no house keys.
export const homeRouting = (home: HomeRouting): Routing => ({ policy: homePolicy(home.engines, home.demo), table: HOME_TABLE, houseFallback: false, envKeys: true });

export type RouteContext = {
  skill: RouteSkill;
  choice: string; // the owner's pick for this skill: AUTO, a model ref (lib/ai.ts), "rules", "agent" or "worker"
  connections: ProviderState[]; // the owner's own (lib/aikeys.ts providerStates)
  online: { desktop: boolean; worker: string | null }; // pressed in the Mac app; the label of a worker that is online
  allowance: Allowance; // live, per bucket; {} when there is no plan
  houseFallback?: boolean; // the owner said Sterling's keys may cover for their own (N5: never without asking)
  signals?: Signal[];
  arms?: ArmStats;
  rand?: () => number;
  openCircuits?: string[]; // "host:model" refs failing right now: tried last in their tier
};

// One thing to try. Model calls carry what askModel needs (`run`, the owner's key) or the host and
// model on Sterling's keys; `bucket` is claimed before the call, `refund` says whether it comes back.
export type Attempt = {
  engine: RouteEngine;
  tier: Tier;
  ref: string; // "host:model" for a model, else the engine
  label: string;
  keys: "own" | "house" | null;
  run?: Extract<Resolved, { kind: "call" }>;
  host?: Host;
  model?: string;
  bucket: Bucket | null;
  refund: boolean;
  worker?: string;
};
export type Plan =
  | { ok: true; skill: RouteSkill; attempts: Attempt[]; arm: string | null }
  // choice: the owner's pick can't run; policy: this server won't allow it; spent: only Sterling's
  // keys could, and that part of the allowance is used up; nothing: no engine can.
  | { ok: false; skill: RouteSkill; code: "choice" | "policy" | "spent" | "nothing"; reason: string };

export const MAX_MODEL_ATTEMPTS = 6; // calls per run stay bounded even when everything is down

const ENGINE_NAMES: Record<RouteEngine, string> = {
  rules: "The built-in rules",
  api: "A model on your own key",
  gateway: "Sterling's models",
  desktop: "The Mac app",
  worker: "A worker",
  agent: "An agent over MCP",
  demo: "The demo",
};

const handoff = (engine: RouteEngine, extra: Partial<Attempt> = {}): Attempt => ({ engine, tier: "free", ref: engine, label: ENGINE_NAMES[engine], keys: null, bucket: null, refund: false, ...extra });

// The host an owner's connection calls: OpenAI itself only at its own address.
function hostOf(run: Extract<Resolved, { kind: "call" }>, states: ProviderState[]): Host {
  if (run.provider !== "openai") return run.provider;
  const s = states.find((x) => x.id === run.conn);
  return s && isOpenAi(s) ? "openai" : "custom";
}

// Why a host is refused here, or "" when it may be called. The cloud's routing table is checked with
// it too (a model on a host that keeps data is refused on save).
export function hostRefusal(host: Host, policy: Policy): string {
  const h = HOSTS[host];
  if (h.local) return policy.allowLocal ? "" : `${HOST_NAMES[host]} only runs on a self-hosted server`;
  if (policy.requireZdr && !h.zdr) return `${HOST_NAMES[host]} keeps what it is sent, and this server only uses providers that keep nothing`;
  return "";
}

// A table ref on the owner's own connections: what askModel would call, or null when they have no
// connection for it (Vertex and Fireworks aren't connections an owner can add yet).
function ownRun(ref: string, states: ProviderState[]): Extract<Resolved, { kind: "call" }> | null {
  const i = ref.indexOf(":");
  const host = ref.slice(0, i) as Host;
  const model = ref.slice(i + 1);
  let aiRef = "";
  if (host === "anthropic") aiRef = model;
  else if (host === "openai") {
    const s = states.find((x) => x.set && isOpenAi(x));
    aiRef = s ? refOf(s.id, model) : "";
  } else if (host === "google" || host === "openrouter" || host === "ollama") aiRef = ref;
  if (!aiRef) return null;
  const r = resolveModel(aiRef, states);
  return r.kind === "call" ? r : null;
}

// The tiers in the order a run walks them: the start tier (from the signals), the tiers above it that
// may be climbed into, then the ones below it, nearest first.
export function tierOrder(spec: RouteSpec, signals: Signal[] = []): TierSpec[] {
  const t = spec.tiers;
  if (!t.length) return [];
  const base = spec.start ? Math.max(0, t.findIndex((x) => x.tier === spec.start)) : 0;
  let start = base;
  for (let i = t.length - 1; i > base; i--) {
    if (t[i].when?.some((s) => signals.includes(s))) {
      start = i;
      break;
    }
  }
  const above = t.slice(start + 1).filter((x) => x.climb);
  return [t[start], ...above, ...t.slice(0, start).reverse()];
}

// The plan for one run. Precedence (ROADMAP 5.2): policy > the owner's pick for the skill > the Mac
// app when pressed > a worker that is online > their own key > the plan's allowance > the default.
export function planRoute(ctx: RouteContext, table: RouteTable, policy: Policy): Plan {
  const { skill } = ctx;
  const fail = (code: "choice" | "policy" | "spent" | "nothing", reason: string): Plan => ({ ok: false, skill, code, reason });
  const on = (e: RouteEngine) => SKILL_ENGINES[skill].includes(e) && (e === "demo" ? policy.demo : policy.engines[e]);

  // The owner's pick runs alone: if it can't, the run says why instead of quietly using something else.
  // A model on their own key is the one exception, when they let the plan's models cover for it
  // (`houseFallback`, on by default since M4.10): the plan's models for this skill follow it.
  const picked: Attempt[] = [];
  let whyNot: { code: "choice" | "policy"; reason: string } | null = null;
  if (ctx.choice && ctx.choice !== AUTO) {
    const c = ctx.choice;
    if (c === "rules" || c === "agent" || c === "worker") {
      if (!on(c)) return fail(SKILL_ENGINES[skill].includes(c) ? "policy" : "choice", `${ENGINE_NAMES[c]} can't do this here; choose another in Settings → AI connections`);
      if (c === "worker" && !ctx.online.worker) return fail("choice", "No worker is online (Settings → AI connections → Workers)");
      return { ok: true, skill, arm: null, attempts: [handoff(c, c === "worker" ? { worker: ctx.online.worker! } : {})] };
    }
    const run = resolveModel(c, ctx.connections);
    const host = run.kind === "call" ? hostOf(run, ctx.connections) : null;
    const refused = run.kind === "call" ? hostRefusal(host!, policy) : null;
    if (!on("api")) whyNot = { code: "policy", reason: "Models on your own key are switched off on this server (ai.engines.api)" };
    else if (run.kind === "missing") whyNot = { code: "choice", reason: run.reason };
    else if (run.kind !== "call") return fail("choice", `Unknown model "${c}"; choose another`);
    else if (refused) whyNot = { code: "policy", reason: `${run.label}: ${refused}` };
    else {
      const tier = table.routes[skill]?.tiers.find((t) => t.models.includes(`${host}:${run.model}`) || t.arms?.some((a) => a.ref === `${host}:${run.model}`))?.tier || "cheap";
      picked.push({ engine: "api", tier, ref: `${host}:${run.model}`, label: run.label, keys: "own", run, host: host!, model: run.model, bucket: null, refund: false });
    }
    if (!(ctx.houseFallback && on("gateway"))) return whyNot ? fail(whyNot.code, whyNot.reason) : { ok: true, skill, arm: null, attempts: picked };
  }
  const isPick = !!(ctx.choice && ctx.choice !== AUTO);

  const spec = table.routes[skill];
  const attempts: Attempt[] = [];
  const notes: { code: "policy" | "spent" | "choice"; text: string }[] = [];
  if (!isPick && spec?.rulesFirst && on("rules")) attempts.push(handoff("rules"));
  if (!isPick && ctx.online.desktop && on("desktop")) attempts.push(handoff("desktop"));
  if (!isPick && ctx.online.worker && on("worker")) attempts.push(handoff("worker", { worker: ctx.online.worker, label: ctx.online.worker }));

  let arm: string | null = null;
  const models: Attempt[] = [];
  if (spec) {
    const order = tierOrder(spec, ctx.signals);
    const seen = new Set<string>();
    // One pick per tier, shared by the owner's keys and Sterling's.
    const leads = new Map<TierSpec, string | null>();
    const refsOf = (t: TierSpec) => {
      let refs = t.models;
      if (t.arms) {
        if (!leads.has(t)) leads.set(t, pickArm(t.arms, ctx.arms, ctx.rand));
        const lead = leads.get(t)!;
        if (lead && arm === null) arm = lead;
        const live = t.arms.filter((a) => a.active).map((a) => a.ref);
        refs = [...(lead ? [lead] : []), ...live.filter((r) => r !== lead), ...t.models.filter((r) => !live.includes(r))];
      }
      // Failing models go to the back of their tier rather than vanish: an all-failing tier is still tried.
      const open = ctx.openCircuits || [];
      return [...refs.filter((r) => !open.includes(r)), ...refs.filter((r) => open.includes(r))];
    };
    const add = (keys: "own" | "house") => {
      for (const t of order) {
        for (const ref of refsOf(t)) {
          const host = ref.slice(0, ref.indexOf(":")) as Host;
          const model = ref.slice(ref.indexOf(":") + 1);
          if (seen.has(`${keys}:${ref}`)) continue;
          if (keys === "own") {
            const run = ownRun(ref, ctx.connections);
            if (!run) continue;
            const why = hostRefusal(hostOf(run, ctx.connections), policy);
            if (why) {
              notes.push({ code: "policy", text: `${run.label}: ${why}` });
              continue;
            }
            seen.add(`own:${ref}`);
            models.push({ engine: "api", tier: t.tier, ref, label: run.label, keys: "own", run, host, model, bucket: null, refund: false });
          } else {
            if (!policy.houseKeys.includes(host)) continue;
            if (hostRefusal(host, policy)) continue;
            // Fix 2: planned from the live allowance; a spent bucket drops its tier, so the run falls down.
            const left = t.bucket ? ctx.allowance[t.bucket] : undefined;
            if (left !== undefined && left <= 0) {
              const text = t.bucket === "cheap" ? "this month's cheap drafts are used up (fair-use cap)" : t.bucket === "premium" ? "this month's premium drafts are used up" : "this month's AI-handled emails are used up";
              notes.push({ code: "spent", text });
              continue;
            }
            seen.add(`house:${ref}`);
            // A tier with a bucket is always claimed, even when the allowance passed in doesn't list it.
            const metered = t.bucket || null;
            models.push({ engine: "gateway", tier: t.tier, ref, label: modelLabel(ref), keys: "house", host, model, bucket: metered, refund: !!metered && policy.refundFailed });
          }
        }
      }
    };
    if (isPick) models.push(...picked);
    else if (on("api")) add("own");
    // N5: an owner with keys of their own moves to Sterling's only while they let it (Settings → Plan and usage).
    const ownKeys = ctx.connections.some((s) => s.set);
    if (on("gateway") && (!ownKeys || ctx.houseFallback)) add("house");
    else if (on("gateway") && policy.houseKeys.length) notes.push({ code: "choice", text: "the plan's models only step in for your own key when you allow it (Settings → Plan and usage)" });
  }
  attempts.push(...models.slice(0, MAX_MODEL_ATTEMPTS));
  // A pick ends here: after it and the plan's models nothing else was chosen.
  if (isPick) return attempts.length ? { ok: true, skill, attempts, arm } : whyNot ? fail(whyNot.code, whyNot.reason) : { ok: true, skill, attempts: picked, arm: null };

  const fb = spec?.fallback;
  if (fb && on(fb) && !attempts.some((a) => a.engine === fb)) attempts.push(handoff(fb));
  if (on("demo")) attempts.push(handoff("demo"));
  if (!attempts.length) {
    const why = [...new Set(notes.map((n) => n.text))].join("; ");
    const code = notes.some((n) => n.code === "policy") ? "policy" : notes.some((n) => n.code === "spent") ? "spent" : notes.length ? "choice" : "nothing";
    return fail(code, `Nothing here can do this yet${why ? ` (${why})` : ""}: connect a model in Settings → AI connections, or switch on a worker`);
  }
  return { ok: true, skill, attempts, arm };
}

// ---- Running a plan ----

export type Answer = { json: unknown; input: number; output: number; costUsd: number };
// Content-free, one per model attempt (M2.3 writes these to model_calls).
export type CallEvent = {
  attempt: Pick<Attempt, "engine" | "tier" | "ref" | "keys" | "bucket">;
  outcome: "ok" | "schema" | "error" | "refused" | "spent";
  ms: number;
  input: number;
  output: number;
  costUsd: number;
  refunded: boolean;
  error?: string;
};
export type RunHooks = {
  call: (a: Attempt, ask: Ask) => Promise<Answer>; // askModel (lib/llm.ts), bound to the owner
  check?: (json: unknown) => unknown; // the skill's own check (cleanDraft, later the format check); throws when the answer won't do
  claim?: (bucket: Bucket, a: Attempt) => Promise<boolean>; // one conditional update (N8); false when spent
  refund?: (bucket: Bucket, a: Attempt) => Promise<void>;
  record?: (e: CallEvent) => void | Promise<void>;
  now?: () => number;
};
export type RunResult =
  | { kind: "answer"; attempt: Attempt; value: unknown; answer: Answer; tried: number }
  // The next step isn't a model call here (a worker, the Mac app, an agent, the rules, the demo): the
  // caller does it; `rest` is what would follow.
  | { kind: "handoff"; attempt: Attempt; rest: Attempt[]; tried: number }
  | { kind: "failed"; reason: string; tried: number; errors: string[] };

// How a failed call counts: a schema failure and a provider error both move to the next attempt
// (fix 1); a refusal skips the rest of its tier.
export function failureKind(err: unknown): "schema" | "refused" | "error" {
  const m = err instanceof Error ? err.message : String(err);
  if (err instanceof SyntaxError || /valid JSON|schema/i.test(m)) return "schema";
  if (/declined/i.test(m)) return "refused";
  return "error";
}

const isCall = (a: Attempt) => a.engine === "api" || a.engine === "gateway";
const short = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export async function runPlan(plan: Plan, ask: Ask, hooks: RunHooks): Promise<RunResult> {
  if (!plan.ok) return { kind: "failed", reason: plan.reason, tried: 0, errors: [] };
  const now = hooks.now || Date.now;
  const errors: string[] = [];
  let tried = 0;
  let refusedTier: Tier | null = null;
  const at = plan.attempts;
  for (let i = 0; i < at.length; i++) {
    const a = at[i];
    if (!isCall(a)) return { kind: "handoff", attempt: a, rest: at.slice(i + 1), tried };
    if (refusedTier === a.tier) continue;
    const base = { attempt: { engine: a.engine, tier: a.tier, ref: a.ref, keys: a.keys, bucket: a.bucket }, input: 0, output: 0, costUsd: 0 };
    // Fix 3: claim before the call; a claim that fails means it was spent since the plan: fall down.
    if (a.bucket) {
      if (!hooks.claim) throw new Error("A paid call needs a claim");
      if (!(await hooks.claim(a.bucket, a))) {
        await hooks.record?.({ ...base, outcome: "spent", ms: 0, refunded: false });
        continue;
      }
    }
    const giveBack = async () => {
      if (!a.bucket || !a.refund) return false;
      await hooks.refund?.(a.bucket, a);
      return !!hooks.refund;
    };
    tried++;
    const t0 = now();
    let answer: Answer;
    try {
      answer = await hooks.call(a, ask);
    } catch (err) {
      const kind = failureKind(err);
      if (kind === "refused") refusedTier = a.tier;
      errors.push(`${a.label}: ${short(err)}`);
      const refunded = await giveBack();
      await hooks.record?.({ ...base, outcome: kind, ms: now() - t0, refunded, error: short(err) });
      continue;
    }
    const spent = { ...base, input: answer.input, output: answer.output, costUsd: answer.costUsd, ms: now() - t0 };
    let value: unknown;
    try {
      value = hooks.check ? hooks.check(answer.json) : answer.json;
    } catch (err) {
      // Fix 1: an answer that fails the check counts like a 5xx: the next provider in the tier.
      errors.push(`${a.label}: ${short(err)}`);
      const refunded = await giveBack();
      await hooks.record?.({ ...spent, outcome: "schema", refunded, error: short(err) });
      continue;
    }
    await hooks.record?.({ ...spent, outcome: "ok", refunded: false });
    return { kind: "answer", attempt: a, value, answer, tried };
  }
  return { kind: "failed", reason: errors.at(-1) || "Every model was used up or failed", tried, errors };
}
