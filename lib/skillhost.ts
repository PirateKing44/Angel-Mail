import "server-only";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { isDemo } from "./auth.ts";
import { config } from "./config.ts";
import { publicDemo } from "./publicdemo.ts";
import { askModel } from "./llm.ts";
import { noteKey, providerStates } from "./aikeys.ts";
import { withoutEnvKey } from "./ai.ts";
import { enqueue, hasLiveJob, onlineWorker } from "./workers.ts";
import type { RouteSkill, Routing } from "./router.ts";
import { log } from "./log.ts";
import { edition } from "./editionserver.ts";
import {
  LINK_RUN_SQL,
  MARK_REPLY_SQL,
  PROPOSAL_OUTCOME_SQL,
  RECORD_AGENT_RUN_SQL,
  RECORD_CALL_SQL,
  RECORD_RUN_SQL,
  REPLY_OUTCOME_SQL,
  SETTLE_RUN_SQL,
  callParams,
  runParams,
  type SkillHost,
} from "./skillrun.ts";

// The skill runner's server side (lib/skillrun.ts): askModel bound to the owner, the owner's
// connections and workers, the job queue, the edition's routing (policy, table, house keys; a
// self-hosted server's is homePolicy + HOME_TABLE) and allowance, and the metering tables. Metering never stops a feature: a row that can't be written is logged and skipped. The
// outcome notes below are called where the app already learns what the owner did with a result.

const id = () => randomBytes(8).toString("base64url");

// Writes that only meter: a failure is logged, never thrown.
async function meter(event: string, sql: string, params: unknown[]): Promise<void> {
  try {
    await q(sql, params);
  } catch (e) {
    log.warn(event, { error: e instanceof Error ? e.message : String(e) });
  }
}

// The owner's routing from the edition (lib/edition.ts gateway.routing), with this server's engines.
// On the public demo (lib/publicdemo.ts) an env key is nobody's: visitors never run on the host's keys.
export const routingFor = async (owner: string): Promise<Routing> => {
  const r = await edition().gateway.routing(owner, { engines: config().ai.engines, demo: isDemo() });
  return publicDemo(process.env, isDemo()).on ? { ...r, envKeys: false } : r;
};

// Whether Sterling's own models can run for this owner here (the cloud with house keys): the
// auto-triage menu then offers Automatic.
export async function houseModels(owner: string): Promise<boolean> {
  const r = await routingFor(owner);
  return r.policy.engines.gateway && r.policy.houseKeys.length > 0;
}

// Whether the plan's models step in when a key of the owner's can't run (the cloud, while they let them).
export async function houseCovers(owner: string): Promise<boolean> {
  const r = await routingFor(owner);
  return r.houseFallback && r.policy.engines.gateway && r.policy.houseKeys.length > 0;
}

export function serverHost(): SkillHost {
  // One routing per owner for the life of this host (one request or run).
  const seen = new Map<string, Promise<Routing>>();
  const routing = (owner: string) => {
    let r = seen.get(owner);
    if (!r) seen.set(owner, (r = routingFor(owner)));
    return r;
  };
  return {
    ask: async (owner, a, ask) => {
      // Sterling's own keys (the gateway) are the edition's; a self-hosted server has none.
      if (a.keys === "house") return edition().gateway.ask(owner, a, ask);
      if (!a.run) throw new Error("Sterling's models aren't set up on this server");
      const conn = a.run.conn;
      return askModel(owner, a.run, ask).then(
        (r) => noteKey(owner, conn, null).then(() => r),
        (e) => noteKey(owner, conn, e).then(() => Promise.reject(e)),
      );
    },
    // Where env keys are the operator's (the cloud), they are nobody's own key.
    states: async (owner) => {
      const [r, s] = await Promise.all([routing(owner), providerStates(owner)]);
      return r.envKeys ? s : s.map(withoutEnvKey);
    },
    onlineWorker,
    hasLiveJob,
    enqueue,
    // The plan's allowance is the edition's (lib/edition.ts): every claim granted on a self-hosted copy
    // (selfHostAllowance), the cloud's monthly counters there. Only calls on Sterling's keys claim.
    claim: (owner, bucket, a, units) => edition().allowance.claim(owner, bucket, a, units),
    refund: (owner, bucket, a, units) => edition().allowance.refund(owner, bucket, a, units),
    allowance: (owner) => edition().allowance.allowance(owner),
    saveCall: (row) => meter("model_calls", RECORD_CALL_SQL, callParams(row)),
    saveRun: (row) => meter("skill_outcomes", RECORD_RUN_SQL, runParams(row)),
    policy: async (owner) => (await routing(owner)).policy,
    table: async (owner) => (await routing(owner)).table,
    houseFallback: async (owner) => (await routing(owner)).houseFallback,
    id,
  };
}

type Outcome = { resultId?: string | null; items?: number; outcome?: string };

// What a run's result became (the proposal a triage pass wrote, a profile saved).
export const linkRun = (runId: string, o: Outcome) => meter("skill_outcomes", LINK_RUN_SQL, [runId, o.resultId ?? null, o.items ?? 0, o.outcome ?? ""]);

// A worker answered (or gave up on) the job a run queued.
export const settleJobRun = (jobId: string, ok: boolean, o: Outcome = {}) => meter("skill_outcomes", SETTLE_RUN_SQL, [jobId, ok ? "ok" : "failed", o.resultId ?? null, o.items ?? 0, o.outcome ?? ""]);

// The agent engine: an agent over MCP did the skill's work and saved it here.
export const recordAgentRun = (owner: string, account: string, skill: RouteSkill, agent: string, o: Outcome = {}) =>
  meter("skill_outcomes", RECORD_AGENT_RUN_SQL, [id(), owner, account, skill, agent.slice(0, 120), o.resultId ?? null, o.items ?? 0, o.outcome ?? ""]);

// The owner decided items of a batch (approved, changed, dismissed, removed, undone).
export const noteProposalOutcome = (proposalId: string) => meter("skill_outcomes", PROPOSAL_OUTCOME_SQL, [proposalId]);

// The owner sent (edited or not) or discarded an Agent draft; when it came from a batch's reply item,
// that batch's run is counted again.
export async function noteReplyOutcome(pendingId: string, edited = false): Promise<void> {
  if (edited) await meter("skill_outcomes", MARK_REPLY_SQL, [pendingId, true]);
  await meter("skill_outcomes", REPLY_OUTCOME_SQL, [pendingId]);
}
