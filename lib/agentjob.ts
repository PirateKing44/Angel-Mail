import "server-only";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { asSystem, withAccount } from "./scope.ts";
import { stillOwns } from "./accounts.ts";
import { DEFAULT_ACCOUNT } from "./tenancy.ts";
import { askTurn } from "./llm.ts";
import { TOOLS, type ToolContext } from "./agent.ts";
import { namesFor } from "./owner.ts";
import { fill, fillAll, type Names } from "./brand.ts";
import { jobIn, jobOut } from "./stored.ts";
import { CLAIM_FINISH_SQL, FAIL_SQL, SETTLE_SQL, type JobInput } from "./jobs.ts";
import { RECORD_CALL_SQL, callParams } from "./skillrun.ts";
import { finishAgentPass } from "./autorun.ts";
import { kickAgentJobs } from "./agentkick.ts";
import { log } from "./log.ts";
import { MIN_TURN_MS, type LoopEvent, type LoopState, type LoopTool } from "./agentloop.ts";
import {
  CHECKPOINT_SQL,
  CLAIM_AGENT_JOB_SQL,
  EXPIRE_AGENT_SQL,
  READ_TOOLS,
  SETTLE_AGENT_RUN_SQL,
  STRETCH_MS,
  TRIAGE_AGENT_VERSION,
  YIELD_SQL,
  finishTool,
  runAgentStretch,
  type AgentJob,
  type AgentJobMeta,
  type StretchResult,
} from "./triageagent.ts";

// The server's runner for `triage_agent` jobs (lib/triageagent.ts): claims a stretch, runs it in the
// job's account with the owner's key (lib/llm.ts askTurn) and the MCP tools in-process (lib/agent.ts
// TOOLS, read-only ones only, held to the job's inbox, as an agent with no permission to act or send),
// saves progress after every step, and writes the batch through autorun's finishAgentPass. Called by
// POST /api/jobs/run (Vercel), lib/agentkick.ts and the built-in runner's tick (lib/scheduler.ts).

type Tool = (typeof TOOLS)[number];

// The tools the agent gets, as MCP describes them with this owner's name filled in, minus `account`
// (every call goes to the job's inbox). Refuses to start if one isn't a read-only tool.
export function agentTools(names: Names): { tools: LoopTool[]; byName: Map<string, Tool> } {
  const byName = new Map<string, Tool>();
  const tools: LoopTool[] = READ_TOOLS.map((n) => {
    const t = TOOLS.find((x) => x.name === n);
    if (!t || t.needsSend || t.annotations?.readOnlyHint !== true) throw new Error(`${n} isn't a read-only tool`);
    byName.set(n, t);
    const f = fillAll({ description: t.description, inputSchema: t.inputSchema }, names);
    const props = { ...((f.inputSchema.properties as Record<string, unknown>) || {}) };
    delete props.account;
    return { name: n, description: f.description, input_schema: { ...f.inputSchema, properties: props } };
  });
  const fin = finishTool();
  return { tools: [...tools, { ...fin, description: fill(fin.description, names) }], byName };
}

// Metering writes never stop the job.
async function meter(sql: string, params: unknown[]) {
  try {
    await q(sql, params);
  } catch (e) {
    log.warn("agent job metering", { error: e instanceof Error ? e.message : String(e) });
  }
}

const spend = (s: LoopState) => ({ input: s.input, output: s.output, costUsd: s.costUsd });
const settleRun = (runId: string, ok: boolean, s: LoopState, proposalId?: string, items = 0) =>
  meter(SETTLE_AGENT_RUN_SQL, [runId, ok ? "ok" : "failed", s.calls, s.input, s.output, s.costUsd, proposalId ?? null, items, ok ? "proposed" : ""]);

type Row = { id: string; owner_email: string; account_email: string; account_id?: string | null; tries: number; input: unknown; meta: unknown; created_at: string | Date };
const toJob = (r: Row): AgentJob => ({
  id: r.id,
  owner: r.owner_email,
  account: r.account_email,
  accountId: r.account_id || null,
  tries: r.tries,
  createdAt: new Date(r.created_at).getTime(),
  input: jobOut<JobInput>(r.input)!,
  meta: jobOut<AgentJobMeta>(r.meta)!,
});

async function runStretch(job: AgentJob, runner: string, deadline: number): Promise<StretchResult> {
  const { owner, account, meta } = job;
  if (!(await stillOwns(owner, account))) throw new Error("This inbox was removed");
  const names = await namesFor(owner);
  // An agent with no permission to act or send; the label is what the batch shows.
  const ctx: ToolContext = { owner, tokenId: "", label: meta.label, canSend: false, mayAct: [], names };
  const { tools, byName } = agentTools(names);
  return runAgentStretch(job, {
    turn: (t) => askTurn(owner, meta.run, t),
    tools,
    runTool: async (name, input) => {
      const t = byName.get(name);
      if (!t) throw new Error(`There is no tool named ${name} here`);
      const args = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      try {
        return await t.run({ ...args, account }, ctx);
      } catch (e) {
        throw new Error(fill(e instanceof Error ? e.message : String(e), names));
      }
    },
    checkpoint: async (m) => (await q(CHECKPOINT_SQL, [job.id, runner, jobIn.json(m)])).length > 0,
    yieldJob: async (m) => {
      await q(YIELD_SQL, [job.id, runner, jobIn.json(m)]);
    },
    finish: async (batch, s) => {
      if (!(await q(CLAIM_FINISH_SQL, [job.id, runner]))[0]) throw new Error("Another runner took this job");
      const r = await finishAgentPass(owner, account, meta, batch, spend(s));
      await q(SETTLE_SQL, [job.id, r.error ? "failed" : "done", jobIn.json({ proposalId: r.proposalId || null, items: r.items }), r.error ? r.error.slice(0, 300) : null]);
      await settleRun(meta.runId, !r.error, s, r.proposalId, r.items);
      return { proposalId: r.proposalId, items: r.items };
    },
    fail: async (reason, s) => {
      // Only the runner holding the claim fails the pass; one that lost it says nothing.
      if (!(await q(FAIL_SQL, [job.id, runner, reason.slice(0, 300), false]))[0]) return;
      await finishAgentPass(owner, account, meta, null, spend(s), reason);
      await settleRun(meta.runId, false, s);
    },
    record: (e: LoopEvent) =>
      meter(
        RECORD_CALL_SQL,
        callParams({
          id: randomBytes(8).toString("base64url"),
          run_id: meta.runId,
          owner_email: owner,
          account_email: account,
          skill: "triage",
          engine: "api",
          tier: "premium",
          model: `anthropic:${meta.run.model}`,
          keys: "own",
          bucket: "",
          prompt_version: TRIAGE_AGENT_VERSION,
          outcome: e.outcome,
          input_tokens: e.input,
          output_tokens: e.output,
          cost_usd: e.costUsd,
          latency_ms: Math.max(0, Math.round(e.ms)),
          refunded: false,
        }),
      ),
    deadline,
  });
}

// Stretches nobody picked up and runs that never finished: the inbox's last run says so.
async function expireJobs(): Promise<number> {
  const rows = await q<Row>(EXPIRE_AGENT_SQL);
  for (const r of rows) {
    const meta = jobOut<AgentJobMeta>(r.meta);
    if (!meta?.runId) continue;
    const s = meta.progress || { calls: 0, input: 0, output: 0, costUsd: 0 };
    await withAccount(r.account_id || DEFAULT_ACCOUNT, async () => {
      await finishAgentPass(r.owner_email, r.account_email, meta, null, { input: s.input, output: s.output, costUsd: s.costUsd }, "The agent stopped before it finished").catch((e) => log.error("agent job expiry", e));
      await settleRun(meta.runId, false, { ...(meta.progress || { messages: [], steps: 0, nudges: 0, rejected: 0 }), calls: s.calls, input: s.input, output: s.output, costUsd: s.costUsd });
    });
  }
  return rows.length;
}

// Runs waiting stretches one after another for up to `budgetMs`. A stretch that yields is woken
// again at the end (on Vercel a fresh function picks it up).
export async function runAgentJobs(budgetMs = STRETCH_MS): Promise<{ ran: number; done: number; yielded: number; failed: number; expired: number }> {
  const runner = `server:${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;
  const until = Date.now() + budgetMs;
  const out = { ran: 0, done: 0, yielded: 0, failed: 0, expired: 0 };
  out.expired = await asSystem("agent jobs", expireJobs);
  while (until - Date.now() > MIN_TURN_MS) {
    const rows = await asSystem("agent jobs", () => q<Row>(CLAIM_AGENT_JOB_SQL, [runner]));
    if (!rows[0]) break;
    const job = toJob(rows[0]);
    out.ran++;
    const t0 = Date.now();
    const r: StretchResult = await withAccount(job.accountId || DEFAULT_ACCOUNT, () => runStretch(job, runner, until)).catch((e) => {
      log.error("agent job", e, { job: job.id });
      return { status: "failed", reason: e instanceof Error ? e.message : String(e) } as const;
    });
    out[r.status === "done" ? "done" : r.status === "yielded" ? "yielded" : "failed"]++;
    log.info("agent job stretch", { job: job.id, status: r.status, ms: Date.now() - t0 });
  }
  if (out.yielded) kickAgentJobs();
  return out;
}
