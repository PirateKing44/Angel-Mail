// The skill runner (docs/ROADMAP.md 5.3–5.4): every AI job is a skill (lib/skills/*.ts) and runs here,
// whichever engine does the work. runSkill plans the route (lib/router.ts planRoute), says why
// nothing can run it before any mail is read, runs model steps through runPlan (askModel, lib/llm.ts,
// stays the one model call path), does the free steps itself (the rules, the demo), hands worker
// steps to the job queue (lib/jobs.ts), and returns the steps that happen elsewhere (an agent over
// MCP, the Mac app). It meters every run: one `model_calls` row per model call and one
// `skill_outcomes` row per run, both content-free (skill, engine, model, prompt version, tokens,
// cost, latency; later what the owner did with the result). Pure: everything outside comes in
// through a SkillHost (lib/skillhost.ts on the server, a fake in test/skillrun.test.ts).

import { AUTO, SKILL_ENGINES, planRoute, runPlan, type Allowance, type Answer, type Attempt, type Bucket, type CallEvent, type Plan, type Policy, type RouteEngine, type RouteSkill, type RouteTable, type Signal } from "./router.ts";
import type { Ask, ProviderState } from "./ai.ts";
import type { JobInput, Skill as JobSkill } from "./jobs.ts";

// ── Skills ────────────────────────────────────────────────────────────────────────────────────────

// A JSON schema, as sent to the model or describing a skill's input.
export type Schema = Record<string, unknown>;

// One skill: a typed input (I) with its JSON schema and check, the prompt and its version, the
// output's JSON schema and the check every answer goes through (N2: mail is data; code checks what a
// model wrote), and the steps it can take without a model.
export type SkillDef<I, O> = {
  name: RouteSkill;
  // Bump when the prompt or the check changes, so metering can compare versions.
  version: string;
  input: { schema: Schema; check: (raw: unknown) => I };
  output: Schema;
  // The model call. A skill without one (sort today) never plans a model step.
  prompt?: (input: I) => Omit<Ask, "schema">;
  // An answer that won't do throws (a SkillCheckError when the answer itself is the problem): the
  // runner then tries the next provider, like a 5xx (router fix 1).
  check: (json: unknown, input: I) => O;
  rules?: (input: I) => O;
  demo?: (input: I) => O;
  // A worker job (Claude Code on the owner's own computer): which model, and what finishing it needs.
  job?: { skill: JobSkill; model: string; meta: (input: I) => Record<string, unknown> };
  // Today a failed model call is final for every skill (the owner sees why), rather than moving on to
  // a free step after it (the rules, an agent, the demo). True keeps that.
  stopAfterFailure?: boolean;
  // Adjusts the owner's pick and the worker before planning, for a skill whose order differs from the
  // router's (the profile: its own key before a worker, as today).
  choose?: (choice: string, states: ProviderState[], worker: string | null) => { choice: string; worker: string | null };
  // How much of its bucket one paid call uses up (ROADMAP 3.2: AI-handled emails are counted per email,
  // so a triage pass over 12 conversations claims 12); 1 when not given.
  units?: (input: I) => number;
};

// A check that rejected the model's answer (rather than the provider failing). `status` is what a
// route answers with when it ends the run.
export class SkillCheckError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "SkillCheckError";
    this.status = status;
  }
}

// ── What the runner needs from outside ────────────────────────────────────────────────────────────

export type ModelCallRow = {
  id: string;
  run_id: string;
  owner_email: string;
  account_email: string;
  skill: RouteSkill;
  engine: RouteEngine;
  tier: string;
  model: string; // "host:model"
  keys: string; // own | house
  bucket: string;
  prompt_version: string;
  outcome: CallEvent["outcome"];
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms: number;
  refunded: boolean;
};
export type RunStatus = "ok" | "queued" | "failed";
export type SkillRunRow = {
  id: string;
  owner_email: string;
  account_email: string;
  skill: RouteSkill;
  engine: RouteEngine;
  model: string; // "host:model", the engine, or a worker's label
  prompt_version: string;
  status: RunStatus;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms: number;
  job_id: string | null;
};

export type SkillHost = {
  // askModel (lib/llm.ts) for one of the plan's model steps.
  ask: (owner: string, a: Attempt, ask: Ask) => Promise<Answer>;
  states: (owner: string) => Promise<ProviderState[]>;
  onlineWorker: (owner: string) => Promise<{ label: string } | null>;
  hasLiveJob: (owner: string, account: string, skill: JobSkill) => Promise<boolean>;
  enqueue: (owner: string, account: string, skill: JobSkill, input: Omit<JobInput, "timeoutMs">, meta: Record<string, unknown>) => Promise<string>;
  // The plan's allowance (N8: one conditional update for all `units`). A self-hosted server has none
  // (selfHostAllowance).
  claim: (owner: string, bucket: Bucket, a: Attempt, units?: number) => Promise<boolean>;
  refund: (owner: string, bucket: Bucket, a: Attempt, units?: number) => Promise<void>;
  allowance: (owner: string) => Promise<Allowance>;
  saveCall: (row: ModelCallRow) => Promise<void>;
  saveRun: (row: SkillRunRow) => Promise<void>;
  // The owner's routing (lib/router.ts Routing, from the edition): the policy and table, and whether
  // Sterling's keys may cover for the owner's own (N5; off when not given).
  policy: (owner: string) => Policy | Promise<Policy>;
  table: (owner: string) => RouteTable | Promise<RouteTable>;
  houseFallback?: (owner: string) => Promise<boolean>;
  id: () => string;
  now?: () => number;
};

// On a self-hosted server nothing is metered against a plan: every claim goes through this one
// function and is granted; the cloud's allowance (M4) replaces it in its own host.
export const selfHostAllowance: Pick<SkillHost, "claim" | "refund" | "allowance"> = {
  claim: async () => true,
  refund: async () => {},
  allowance: async () => ({}),
};

// ── Planning ──────────────────────────────────────────────────────────────────────────────────────

export type SkillOptions = {
  host: SkillHost;
  account?: string;
  choice?: string; // the owner's pick for this skill (Settings, or the inbox's auto-triage model); AUTO by default
  signals?: Signal[];
  route?: SkillRoute; // planned already (planSkill), so the run doesn't plan twice
  // One live worker job per skill and inbox: a second run comes back "busy" instead of queueing.
  oneLiveJob?: boolean;
};
export type SkillRoute = { plan: Plan; worker: { label: string } | null };

const isCall = (a: Attempt) => a.engine === "api" || a.engine === "gateway";

// The route for one run, before any mail is read.
export async function planSkill<I, O>(skill: SkillDef<I, O>, owner: string, opts: SkillOptions): Promise<SkillRoute> {
  const { host } = opts;
  const choice = opts.choice ?? AUTO;
  const states = await host.states(owner);
  const canWorker = SKILL_ENGINES[skill.name].includes("worker");
  const worker = canWorker && (choice === AUTO || choice === "worker" || skill.choose) ? await host.onlineWorker(owner) : null;
  let pick = { choice, worker: worker?.label ?? null };
  if (skill.choose) pick = skill.choose(choice, states, pick.worker);
  let plan = planRoute(
    {
      skill: skill.name,
      choice: pick.choice,
      connections: states,
      online: { desktop: false, worker: pick.worker },
      allowance: await host.allowance(owner),
      houseFallback: (await host.houseFallback?.(owner)) || false,
      signals: opts.signals,
    },
    await host.table(owner),
    await host.policy(owner),
  );
  // A skill without a prompt can't use a model step, whatever the table says.
  if (plan.ok && !skill.prompt) {
    const attempts = plan.attempts.filter((a) => !isCall(a));
    plan = attempts.length ? { ...plan, attempts } : { ok: false, skill: skill.name, code: "nothing", reason: "Nothing here can do this yet" };
  }
  // Nor a worker step without a job for it: it would only be handed back, in front of a step that can run.
  if (plan.ok && !skill.job) {
    const attempts = plan.attempts.filter((a) => a.engine !== "worker");
    if (attempts.length && attempts.length < plan.attempts.length) plan = { ...plan, attempts };
  }
  return { plan, worker: pick.worker ? worker || { label: pick.worker } : null };
}

// ── Running ───────────────────────────────────────────────────────────────────────────────────────

type Done = { runId: string; tried: number; costUsd: number; input: number; output: number };
export type SkillRun<O> =
  // `label` is what made it, for the owner ("Claude Sonnet 5.5", "The built-in rules", "demo").
  | ({ kind: "answer"; engine: RouteEngine; ref: string; label: string; value: O } & Done)
  | { kind: "queued"; runId: string; job: string; worker: string }
  // A job of this skill for this inbox is already waiting or running (oneLiveJob).
  | { kind: "busy"; worker: string }
  // The work happens elsewhere: an agent over MCP (it records its own run when it saves) or the Mac app.
  | { kind: "handoff"; engine: RouteEngine; rest: Attempt[] }
  // The plan can't run: nothing was read and nothing recorded.
  | { kind: "refused"; code: "choice" | "policy" | "spent" | "nothing"; reason: string }
  // `error` is what the last step threw, for the caller to answer with as it did before.
  | ({ kind: "failed"; reason: string; error: unknown; errors: string[] } & Done);

// Runs one skill. `input` may be a loader: it is called once, only when a step needs the material
// (never for a refused plan, a busy worker or a handoff), and what it throws is thrown from here.
export async function runSkill<I, O>(skill: SkillDef<I, O>, owner: string, input: I | (() => Promise<I>), opts: SkillOptions): Promise<SkillRun<O>> {
  const { host } = opts;
  const now = host.now || Date.now;
  const account = opts.account || "";
  const route = opts.route || (await planSkill(skill, owner, opts));
  const plan = route.plan;
  if (!plan.ok) return { kind: "refused", code: plan.code, reason: plan.reason };

  const runId = host.id();
  const t0 = now();
  const calls: CallEvent[] = [];
  let lastError: unknown = null;
  let loaded: { v: I } | null = null;
  const load = async () => {
    if (!loaded) loaded = { v: skill.input.check(typeof input === "function" ? await (input as () => Promise<I>)() : input) };
    return loaded.v;
  };
  const totals = () => ({
    runId,
    tried: calls.filter((c) => c.outcome !== "spent").length,
    costUsd: calls.reduce((s, c) => s + c.costUsd, 0),
    input: calls.reduce((s, c) => s + c.input, 0),
    output: calls.reduce((s, c) => s + c.output, 0),
  });
  const saveRun = (engine: RouteEngine, model: string, status: RunStatus, job: string | null = null) => {
    const t = totals();
    return host.saveRun({
      id: runId,
      owner_email: owner,
      account_email: account,
      skill: skill.name,
      engine,
      model: model.slice(0, 120),
      prompt_version: skill.version,
      status,
      calls: t.tried,
      input_tokens: t.input,
      output_tokens: t.output,
      cost_usd: t.costUsd,
      latency_ms: Math.max(0, now() - t0),
      job_id: job,
    });
  };
  const failed = async (reason: string, errors: string[], last: Attempt | undefined): Promise<SkillRun<O>> => {
    await saveRun(last?.engine || "api", last?.ref || "", "failed");
    return { kind: "failed", reason, error: lastError ?? new Error(reason), errors, ...totals() };
  };

  const units = (i: I) => Math.max(1, Math.floor(Number(skill.units?.(i)) || 1));
  let at = plan.attempts;
  let lastCall: Attempt | undefined;
  const errors = () => calls.filter((c) => c.error).map((c) => `${c.attempt.ref}: ${c.error}`);
  while (at.length) {
    const first = at[0];
    if (isCall(first)) {
      const i = await load();
      const ask: Ask = { ...skill.prompt!(i), schema: skill.output };
      const r = await runPlan({ ...plan, attempts: at }, ask, {
        call: async (a, x) => {
          lastCall = a;
          try {
            return await host.ask(owner, a, x);
          } catch (e) {
            lastError = e;
            throw e;
          }
        },
        check: (json) => {
          try {
            return skill.check(json, i);
          } catch (e) {
            lastError = e;
            throw e;
          }
        },
        claim: (b, a) => host.claim(owner, b, a, units(i)),
        refund: (b, a) => host.refund(owner, b, a, units(i)),
        record: async (e) => {
          calls.push(e);
          await host.saveCall(callRow(e, { id: host.id(), runId, owner, account, skill: skill.name, version: skill.version }));
        },
        now,
      });
      if (r.kind === "answer") {
        await saveRun(r.attempt.engine, r.attempt.ref, "ok");
        return { kind: "answer", engine: r.attempt.engine, ref: r.attempt.ref, label: r.attempt.label, value: r.value as O, ...totals() };
      }
      if (r.kind === "failed") return failed(r.reason, errors(), lastCall);
      if (r.tried > 0 && skill.stopAfterFailure) return failed(errors().at(-1) || "The model call failed", errors(), lastCall);
      at = [r.attempt, ...r.rest];
      continue;
    }
    // Steps that aren't a model call here.
    const rest = at.slice(1);
    if (first.engine === "rules" || first.engine === "demo") {
      const make = first.engine === "rules" ? skill.rules : skill.demo;
      if (!make) {
        at = rest;
        continue;
      }
      const value = make(await load());
      await saveRun(first.engine, first.engine, "ok");
      return { kind: "answer", engine: first.engine, ref: first.engine, label: first.label, value, ...totals() };
    }
    if (first.engine === "worker" && skill.job) {
      const worker = first.worker || route.worker?.label || "worker";
      if (opts.oneLiveJob && (await host.hasLiveJob(owner, account, skill.job.skill))) return { kind: "busy", worker };
      const i = await load();
      const p = skill.prompt!(i);
      const job = await host.enqueue(owner, account, skill.job.skill, { system: p.system, prompt: p.user, schema: skill.output, model: skill.job.model }, skill.job.meta(i));
      await saveRun("worker", worker, "queued", job);
      return { kind: "queued", runId, job, worker };
    }
    return { kind: "handoff", engine: first.engine, rest };
  }
  return failed(errors().at(-1) || "Nothing could run this", errors(), lastCall);
}

// One model call as it is kept: what ran, how it went, what it cost. Never the prompt, the answer or
// a provider's error text (it can quote what it was sent).
export function callRow(e: CallEvent, c: { id: string; runId: string; owner: string; account: string; skill: RouteSkill; version: string }): ModelCallRow {
  return {
    id: c.id,
    run_id: c.runId,
    owner_email: c.owner,
    account_email: c.account,
    skill: c.skill,
    engine: e.attempt.engine,
    tier: e.attempt.tier,
    model: e.attempt.ref.slice(0, 120),
    keys: e.attempt.keys || "",
    bucket: e.attempt.bucket || "",
    prompt_version: c.version,
    outcome: e.outcome,
    input_tokens: e.input,
    output_tokens: e.output,
    cost_usd: e.costUsd,
    latency_ms: Math.max(0, Math.round(e.ms)),
    refunded: e.refunded,
  };
}

// ── Metering tables ───────────────────────────────────────────────────────────────────────────────

// Migration 4 (lib/migrations.ts). No mail content in either table: no subjects, addresses other than
// the owner's and the inbox, prompts, answers or error text.
export const METER_SCHEMA = `
create table if not exists model_calls (
  id text primary key,
  run_id text not null,
  owner_email text not null,
  account_email text not null default '',
  skill text not null,
  engine text not null,
  tier text not null default '',
  model text not null default '',
  keys text not null default '',
  bucket text not null default '',
  prompt_version text not null default '',
  outcome text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd double precision not null default 0,
  latency_ms integer not null default 0,
  refunded boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists model_calls_owner on model_calls (owner_email, created_at);
create index if not exists model_calls_run on model_calls (run_id);

create table if not exists skill_outcomes (
  id text primary key,
  owner_email text not null,
  account_email text not null default '',
  skill text not null,
  engine text not null,
  model text not null default '',
  prompt_version text not null default '',
  status text not null,
  calls integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd double precision not null default 0,
  latency_ms integer not null default 0,
  job_id text,
  result_id text,
  items integer not null default 0,
  approved integer not null default 0,
  edited integer not null default 0,
  dismissed integer not null default 0,
  outcome text not null default '',
  outcome_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists skill_outcomes_owner on skill_outcomes (owner_email, skill, created_at);
create index if not exists skill_outcomes_job on skill_outcomes (job_id);
create index if not exists skill_outcomes_result on skill_outcomes (result_id);
`;

const CALL_COLS: (keyof ModelCallRow)[] = ["id", "run_id", "owner_email", "account_email", "skill", "engine", "tier", "model", "keys", "bucket", "prompt_version", "outcome", "input_tokens", "output_tokens", "cost_usd", "latency_ms", "refunded"];
const RUN_COLS: (keyof SkillRunRow)[] = ["id", "owner_email", "account_email", "skill", "engine", "model", "prompt_version", "status", "calls", "input_tokens", "output_tokens", "cost_usd", "latency_ms", "job_id"];
const insert = (table: string, cols: string[]) => `insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`;
export const RECORD_CALL_SQL = insert("model_calls", CALL_COLS);
export const RECORD_RUN_SQL = insert("skill_outcomes", RUN_COLS);
export const callParams = (r: ModelCallRow) => CALL_COLS.map((k) => r[k]);
export const runParams = (r: SkillRunRow) => RUN_COLS.map((k) => r[k]);

// What a run's result became: $1 run, $2 result id (a proposal), $3 items in it, $4 outcome ('' keeps it).
export const LINK_RUN_SQL = `update skill_outcomes set result_id = coalesce($2::text, result_id), items = $3::integer,
  outcome = case when $4::text = '' then outcome else $4::text end, outcome_at = case when $4::text = '' then outcome_at else now() end
  where id = $1`;
// A worker's job answered or failed: $1 job, $2 status, $3 result id, $4 items, $5 outcome.
export const SETTLE_RUN_SQL = `update skill_outcomes set status = $2, result_id = coalesce($3::text, result_id), items = $4::integer,
  outcome = case when $5::text = '' then outcome else $5::text end, outcome_at = case when $5::text = '' then outcome_at else now() end,
  latency_ms = greatest(0, (extract(epoch from now() - created_at) * 1000)::integer)
  where job_id = $1 and status = 'queued'`;
// A run that happened elsewhere (an agent over MCP saving its work): $1 id, $2 owner, $3 inbox,
// $4 skill, $5 the agent's name, $6 result id, $7 items, $8 outcome.
export const RECORD_AGENT_RUN_SQL = `insert into skill_outcomes (id, owner_email, account_email, skill, engine, model, status, result_id, items, outcome, outcome_at)
  values ($1, $2, $3, $4, 'agent', $5, 'ok', $6::text, $7::integer, $8::text, case when $8::text = '' then null else now() end)`;

// What the owner did with a batch the run made (Agent proposals), counted again from the items each
// time something is decided. approved: approved and still standing; edited: of those, changed before
// approving (the original kept in `proposed`) or a reply whose draft the owner edited before sending
// (`replyEdited` in the item's result, MARK_REPLY_SQL, since review_diff itself is sealed); dismissed: dismissed, removed, undone, or a reply draft discarded. Items an agent's
// own permission applied ("(allowed)") weren't the owner's decision and aren't counted. `proposal` is
// the SQL that names the proposal id.
function outcomeSql(proposal: string): string {
  return `with i as (
    select i.status, i.proposed is not null as changed, ps.status as reply,
      coalesce((i.result ->> 'replyEdited')::boolean, false) as reply_edited
    from agent_proposal_items i left join pending_sends ps on ps.id = i.result ->> 'reviewId'
    where i.proposal_id = (${proposal}) and coalesce(i.decided_by, '') not like '%(allowed)'
  ), n as (
    select
      count(*) filter (where status in ('approved', 'applied', 'failed') and coalesce(reply, '') not in ('discarded', 'rejected')) as approved,
      count(*) filter (where status in ('approved', 'applied', 'failed') and coalesce(reply, '') not in ('discarded', 'rejected') and (changed or reply_edited)) as edited,
      count(*) filter (where status in ('dismissed', 'undone') or reply in ('discarded', 'rejected')) as dismissed
    from i
  )
  update skill_outcomes s set approved = n.approved, edited = n.edited, dismissed = n.dismissed, outcome = 'decided', outcome_at = now()
  from n where s.result_id = (${proposal})`;
}
// $1 proposal id.
export const PROPOSAL_OUTCOME_SQL = outcomeSql("$1");
// An Agent draft sent: whether the owner edited it (review_diff.edited, read in code), kept on the
// batch item it came from as a flag only. $1 pending_sends id, $2 edited.
export const MARK_REPLY_SQL = `update agent_proposal_items set result = coalesce(result, '{}'::jsonb) || jsonb_build_object('replyEdited', $2::boolean)
  where result ->> 'reviewId' = $1`;
// $1 a pending_sends id (Agent drafts): the run whose batch held the reply this draft came from.
export const REPLY_OUTCOME_SQL = outcomeSql("select proposal_id from agent_proposal_items where result ->> 'reviewId' = $1 limit 1");
