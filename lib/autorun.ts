import "server-only";
import { itemOut } from "./stored.ts";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { withAccount } from "./scope.ts";
import { HttpError, isDemo } from "./auth.ts";
import { ownWordsOnly } from "./errors.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { listAccounts, stillOwns } from "./accounts.ts";
import { edition } from "./editionserver.ts";
import { recentDecisions } from "./pending.ts";
import { getSettings } from "./reminders.ts";
import { parseWhen } from "./remind.ts";
import { createProposal, expireHandled } from "./proposals.ts";
import { personaFor } from "./learning.ts";
import { replyInVoice } from "./voicedraft.ts";
import { planSkill, runSkill, type SkillHost, type SkillRoute } from "./skillrun.ts";
import { linkRun, recordAgentRun, serverHost } from "./skillhost.ts";
import { enqueue } from "./workers.ts";
import { kickAgentJobs } from "./agentkick.ts";
import { LIVE_AGENT_SQL, TRIAGE_AGENT_JOB, TRIAGE_AGENT_VERSION, agentSystem, type AgentJobMeta } from "./triageagent.ts";
import { sortSkill } from "./skills/sort.ts";
import { triageSkill, type Batch, type TriageInput } from "./skills/triage.ts";
import {
  AGENT_CLAIM_SQL,
  CLAIM_RUN_SQL,
  DEFAULT_ENABLED,
  DEFAULT_MODEL,
  SEED_INBOXES_SQL,
  SEED_INBOX_SQL,
  TRIAGE_AGENT_INFO,
  TRIAGE_AGENT_MODEL,
  TRIAGE_AGENT_REF,
  TRIAGE_SCHEMA,
  AUTO_TRIAGE_REF,
  cleanTriageModel,
  userPrompt,
  MODELS,
  MAX_TEXT,
  cleanHours,
  isDue,
  learningNotes,
  sweepModel,
  sweepSince,
  modelInfo,
  pickCandidates,
  readModelItems,
  voiceReplyTargets,
  type Candidate,
  type PastItem,
  type RunResult,
  type TriageSettings,
} from "./autotriage.ts";
import type { ProposalAction } from "./propose.ts";
import { log } from "./log.ts";

// Auto triage on the server (lib/autotriage.ts): the cron (/api/cron/autotriage) and Run now call
// runDue / runOne. A run reads new Inbox mail, asks the chosen model (or the free rules), and stores
// one proposal batch. It never applies anything and never sends.

type SRow = {
  owner_email: string;
  account_id: string;
  account_email: string;
  enabled: boolean;
  every_hours: number;
  model: string;
  last_run_at: string | Date | null;
  last_result: RunResult | string | null;
};
const ms = (d: string | Date | null) => (d ? new Date(d).getTime() : null);
const toSettings = (r: SRow): TriageSettings => ({
  account: r.account_email,
  enabled: r.enabled,
  everyHours: cleanHours(r.every_hours),
  model: cleanTriageModel(r.model) || MODELS[0].id,
  lastRunAt: ms(r.last_run_at),
  lastResult: typeof r.last_result === "string" ? JSON.parse(r.last_result) : r.last_result,
});

// Every linked inbox with its settings (on by itself, until the owner turns it off).
export async function triageSettings(owner: string): Promise<TriageSettings[]> {
  const accounts = isDemo() ? [{ email: owner }] : await listAccounts(owner);
  const rows = await q<SRow>("select * from autotriage_settings where owner_email = $1", [owner]);
  return accounts.map(
    (a) => (rows.find((r) => r.account_email === a.email) && toSettings(rows.find((r) => r.account_email === a.email)!)) || { account: a.email, enabled: DEFAULT_ENABLED, everyHours: 6, model: DEFAULT_MODEL, lastRunAt: null, lastResult: null },
  );
}

export async function saveTriageSettings(owner: string, account: string, patch: { enabled?: boolean; everyHours?: number; model?: string }): Promise<void> {
  const cur = (await triageSettings(owner)).find((s) => s.account === account);
  if (!cur) throw new HttpError(403, "Not one of your inboxes");
  const next = {
    enabled: patch.enabled ?? cur.enabled,
    every: patch.everyHours !== undefined ? cleanHours(patch.everyHours) : cur.everyHours,
    model: patch.model !== undefined ? cleanTriageModel(patch.model) || cur.model : cur.model,
  };
  await q(
    `insert into autotriage_settings (owner_email, account_email, enabled, every_hours, model) values ($1, $2, $3, $4, $5)
     on conflict (owner_email, account_email) do update set enabled = $3, every_hours = $4, model = $5`,
    [owner, account, next.enabled, next.every, next.model],
  );
}

// This month's runs and their cost, for the settings panel.
export async function monthSpend(owner: string): Promise<{ runs: number; costUsd: number }> {
  const r = await q<{ n: string | number; c: string | number | null }>(
    "select count(*) as n, sum(cost_usd) as c from autotriage_runs where owner_email = $1 and started_at >= date_trunc('month', now())",
    [owner],
  );
  return { runs: Number(r[0]?.n || 0), costUsd: Number(r[0]?.c || 0) };
}

// The cron: every inbox that is on and due, for every owner, a few side by side. Inboxes without settings
// get theirs first (on). Only for an owner who may sign in and use the app: someone taken off the list,
// or without a plan, has nothing read. Passes start for START_MS at most; an inbox left over is first in
// the next round (longest since its last run first).
const AT_ONCE = 8;
const START_MS = 150_000;
export async function runDue(now = Date.now()): Promise<RunResult[]> {
  await q(SEED_INBOXES_SQL, [DEFAULT_MODEL]).catch((e) => log.error("autotriage seed", e));
  const rows = await q<SRow>("select * from autotriage_settings where enabled order by last_run_at nulls first");
  const may = new Map<string, Promise<boolean>>();
  const mayRun = (owner: string) => {
    if (!may.has(owner)) may.set(owner, (async () => (await edition().signIn.session(owner)) && (await edition().access(owner)).ok)().catch(() => false));
    return may.get(owner)!;
  };
  const due = rows.filter((r) => isDue(toSettings(r), now));
  // Each inbox's pass runs in its own account (lib/scope.ts), so what it writes lands there.
  // An inbox that was removed, or whose owner was, is skipped before anything is claimed or read (C13).
  const out: (RunResult | null)[] = [];
  const started = Date.now();
  let left = 0;
  const queue = [...due];
  const line = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const row = r;
      if (Date.now() - started > START_MS) {
        left++;
        continue;
      }
      out.push(await withAccount(row.account_id, async () => ((await mayRun(row.owner_email)) && (await stillOwns(row.owner_email, row.account_email)) ? runOne(row.owner_email, row.account_email) : null)).catch((e) => ({ at: now, candidates: 0, items: 0, costUsd: 0, model: row.model, error: String(e?.message || e) }) as RunResult));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, line));
  if (left) log.warn("autotriage left over", { left });
  return out.filter(Boolean) as RunResult[];
}

// What the pass is about to look at, for Run now and for agents (triage_candidates): new and
// unhandled Inbox mail with each conversation's latest message from someone else.
export async function candidatesFor(owner: string, box: MailProvider, account: string, since: number | null): Promise<Candidate[]> {
  const proposed = await q<{ thread_id: string; at: string | Date }>(
    `select i.thread_id, max(p.created_at) as at from agent_proposal_items i join agent_proposals p on p.id = i.proposal_id
     where p.owner_email = $1 and p.account_email = $2 group by i.thread_id`,
    [owner, account],
  );
  const proposedAt = new Map(proposed.map((r) => [r.thread_id, ms(r.at)!]));
  const first = await box.list("inbox");
  const more = first.next ? await box.list("inbox", undefined, first.next).catch(() => null) : null;
  const picked = pickCandidates([...first.threads, ...(more?.threads || [])], { since, proposedAt, now: Date.now() });
  const out: Candidate[] = [];
  // A few at a time, so Gmail isn't asked for 25 conversations at once.
  for (let i = 0; i < picked.length; i += 4) {
    const batch = await Promise.all(
      picked.slice(i, i + 4).map(async (t) => {
        const th = await box.thread(t.id).catch(() => null);
        const theirs = th ? [...th.messages].reverse().find((m) => !m.fromMe && !m.reminderNote) : undefined;
        const sender = theirs?.from || t.participants.find((p) => p.name !== "me") || t.participants[0] || { name: "", email: "" };
        return {
          id: t.id,
          date: t.date,
          from: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
          fromEmail: (sender.email || "").toLowerCase(),
          subject: t.subject,
          snippet: t.snippet,
          unread: t.unread,
          lastFromMe: t.lastFromMe,
          unsubscribable: !!t.unsubscribable,
          label: t.label,
          starred: t.starred,
          messages: t.messageCount,
          text: theirs?.text?.replace(/\n{3,}/g, "\n\n").slice(0, MAX_TEXT),
        } satisfies Candidate;
      }),
    );
    out.push(...batch);
  }
  return out;
}

// What the owner (`who`) did with earlier proposals and drafted replies in this inbox.
export async function notesFor(owner: string, account: string, who?: string): Promise<{ notes: string[]; past: PastItem[] }> {
  const rows = await q<{ action: ProposalAction; proposed: { action: ProposalAction } | string | null; status: string; decided_by: string | null; thread: { from?: string; fromEmail?: string; subject?: string } | string }>(
    `select i.action, i.proposed, i.status, i.decided_by, i.thread from agent_proposal_items i join agent_proposals p on p.id = i.proposal_id
     where p.owner_email = $1 and p.account_email = $2 and i.status <> 'pending' and coalesce(i.decided_by, '') not like '%(allowed)'
     order by i.decided_at desc nulls last limit 300`,
    [owner, account],
  );
  const past: PastItem[] = rows.map((r) => {
    // Stored encrypted (lib/stored.ts).
    const o = itemOut<unknown, { from?: string; fromEmail?: string; subject?: string }, { action: ProposalAction }>(r);
    const t = o.thread || {};
    return { action: r.action, proposedAction: o.proposed?.action || null, status: r.status, decidedBy: r.decided_by, fromEmail: (t.fromEmail || "").toLowerCase(), from: t.from || "", subject: t.subject || "" };
  });
  const replies = (await recentDecisions(owner, account, 12)).map((p) => ({ subject: p.mail.subject, changed: p.diff?.edited ? p.diff.summary : null, note: p.note }));
  return { notes: learningNotes(past, replies, 40, who), past };
}

// One pass over one inbox. Claims the inbox first so two runs never overlap.
// `sweep` (Sweep now, ⇧T): the owner asked for it between the scheduled passes, so it looks a little
// further back (sweepSince) and runs where the server can start it (sweepModel).
export async function runOne(owner: string, account: string, opts: { sweep?: boolean } = {}): Promise<RunResult> {
  const claimed = await q<SRow>(CLAIM_RUN_SQL, [owner, account]);
  if (!claimed[0]) {
    // Run now on an inbox never set up: make its row, then claim.
    await q(SEED_INBOX_SQL, [owner, account, DEFAULT_MODEL]);
    const again = await q<SRow>(CLAIM_RUN_SQL, [owner, account]);
    if (!again[0]) throw new Error("A run is already going for this inbox");
    claimed.push(again[0]);
  }
  const s = toSettings(claimed[0]);
  const model = opts.sweep ? sweepModel(s.model) : s.model === "agent" ? "rules" : s.model;
  const started = Date.now();
  // The split of the old one-call pass (ROADMAP 5.3): the built-in rules are the `sort` skill, a
  // model or a worker the `triage` skill; both go through the skill runner (lib/skillrun.ts).
  const skill = model === "rules" ? sortSkill : triageSkill;
  // The agent on the API (roadmap M2.7) plans like Claude Sonnet 5.5 on the owner's key (the key and
  // the policy are checked before any mail is read), then runs as a job (lib/triageagent.ts).
  const loop = model === TRIAGE_AGENT_REF;
  const host = serverHost();
  // What the chosen model runs on now (Settings → AI connections); a provider without a key stops
  // the run with the reason before any mail is read. A worker that is offline only matters once
  // there is mail for it.
  const route = await planSkill(skill, owner, { host, account, choice: loop ? TRIAGE_AGENT_MODEL : model });
  const first = route.plan.ok ? route.plan.attempts[0] : null;
  const result: RunResult = { at: started, candidates: 0, items: 0, costUsd: 0, model: loop ? TRIAGE_AGENT_INFO.label : first?.run ? first.run.label : first?.keys === "house" ? first.label : modelInfo(model).label, ...(opts.sweep ? { sweep: true } : {}) };
  let tokens = { input: 0, output: 0 };
  try {
    if (!route.plan.ok && model !== "worker") throw new Error(route.plan.reason);
    // The agent runs on the owner's own key only: the plan's models can't stand in for it.
    if (loop && route.plan.ok && !first?.run) throw new Error("The Claude agent needs an Anthropic key (Settings → AI connections)");
    const box = await mailboxFor(owner, account);
    await expireHandled(owner, box, account);
    const candidates = await candidatesFor(owner, box, account, opts.sweep ? sweepSince(s.lastRunAt, started) : s.lastRunAt);
    result.candidates = candidates.length;
    if (candidates.length) {
      if (!route.plan.ok) throw new Error(route.worker ? route.plan.reason : "No worker was online to run this pass (Settings → AI connections)");
      // Who the inbox belongs to, from the profile ("How you use email"), not written into the prompt.
      const persona = await personaFor(owner, account, box);
      const { notes, past } = await notesFor(owner, account, persona.name);
      const input: TriageInput = { account, candidates, notes, past, persona, now: started, remind: await getSettings(owner) };
      if (loop) {
        // The agent writes the batch on its own time; finishAgentPass stores it when it finishes.
        result.jobId = await queueAgentPass(owner, account, input, route, host, result.model);
        result.working = true;
      } else {
        const r = await runSkill(skill, owner, input, { host, account, route, oneLiveJob: true });
        let picked: Batch = { items: [], summary: "" };
        // The worker writes the batch on its own time; finishTriageJob stores it when it answers.
        if (r.kind === "queued") result.jobId = r.job;
        else if (r.kind === "busy") throw new Error("The worker already has a pass for this inbox");
        else if (r.kind === "failed") throw r.error;
        else if (r.kind !== "answer") throw new Error(r.kind === "refused" ? r.reason : "Nothing here can run this pass");
        else {
          picked = r.value;
          // On Automatic, what actually wrote it (a plan model, or the rules once the allowance is spent).
          // (or, when the chosen model's own key couldn't, the plan's model that stepped in).
          if (model === AUTO_TRIAGE_REF || r.engine === "gateway") result.model = r.label;
          tokens = { input: r.input, output: r.output };
          result.costUsd = r.costUsd;
        }
        // On Automatic the pass sorts and Draft for me's writer writes its replies (Sonnet in the cloud).
        if (r.kind === "answer" && model === AUTO_TRIAGE_REF && r.engine !== "rules") result.costUsd += await writeReplies(owner, account, box, picked, candidates);
        result.items = picked.items.length;
        result.proposalId = await saveBatch(owner, box, picked, result.model);
        if (r.kind === "answer") await linkRun(r.runId, { resultId: result.proposalId, items: result.items });
      }
    }
  } catch (e) {
    result.error = ownWordsOnly(e);
    log.error("autotriage", e, { account });
  }
  await q("update autotriage_settings set running_at = null, last_run_at = $3, last_result = $4::jsonb where owner_email = $1 and account_email = $2", [
    owner,
    account,
    new Date(started),
    JSON.stringify(result),
  ]);
  // A queued pass hasn't reviewed anything yet. Its completion records the
  // candidates and suggestions once, in finishTriageJob or finishAgentPass.
  if (!result.jobId) await q(
    "insert into autotriage_runs (id, owner_email, account_email, model, candidates, items, proposal_id, input_tokens, output_tokens, cost_usd, error) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    [randomBytes(8).toString("base64url"), owner, account, model, result.candidates, result.items, result.proposalId || null, tokens.input, tokens.output, result.costUsd, result.error || null],
  );
  if (result.working) kickAgentJobs();
  return result;
}

// The pass's suggested replies written again by the draft skill (lib/voicedraft.ts replyInVoice), a
// few at a time; one that can't be written keeps the pass's own text. Returns what they cost.
const REPLY_AT_ONCE = 3;
async function writeReplies(owner: string, account: string, box: MailProvider, picked: Batch, candidates: Candidate[]): Promise<number> {
  const asks = voiceReplyTargets(picked.items, candidates);
  let cost = 0;
  for (let i = 0; i < asks.length; i += REPLY_AT_ONCE) {
    await Promise.all(
      asks.slice(i, i + REPLY_AT_ONCE).map(async (a) => {
        const d = await replyInVoice(owner, account, box, { mode: "reply", threadId: a.threadId, to: a.to, subject: a.subject, notes: "" });
        if (!d?.text.trim()) return;
        picked.items[a.index] = { ...picked.items[a.index], params: { ...picked.items[a.index].params, body: d.text } };
        cost += d.costUsd;
      }),
    );
  }
  return cost;
}

// One pass's batch as Agent proposals shows it (nothing when it is empty). Returns its id.
async function saveBatch(owner: string, box: MailProvider, picked: Batch, label: string): Promise<string | undefined> {
  if (!picked.items.length) return undefined;
  const p = await createProposal(owner, box, { tokenId: null, label: `Auto triage · ${label}` }, {
    title: `Inbox pass: ${picked.items.length} ${picked.items.length === 1 ? "suggestion" : "suggestions"}`,
    rationale: picked.summary,
    items: picked.items,
    source: "auto",
    model: label,
  });
  return p.id;
}

// The agent on the API (lib/triageagent.ts): one `triage_agent` job with the prompt, the candidates
// and what to call, and the run's metering row (queued until the job ends). Then the runner is woken
// (lib/agentkick.ts, by runOne once the inbox's last run is written). Returns the job id; a pass
// already going for this inbox is an error.
async function queueAgentPass(owner: string, account: string, input: TriageInput, route: SkillRoute, host: SkillHost, label: string): Promise<string> {
  const a = route.plan.ok ? route.plan.attempts[0] : null;
  if (!a?.run) throw new Error(route.plan.ok ? "The Claude agent needs an Anthropic key (Settings → AI connections)" : route.plan.reason);
  if ((await q(LIVE_AGENT_SQL, [owner, account])).length) throw new Error("The agent is already working on a pass for this inbox");
  const runId = host.id();
  const meta: AgentJobMeta = { candidates: input.candidates, started: input.now, runId, run: a.run, label, remind: input.remind };
  const job = await enqueue(
    owner,
    account,
    TRIAGE_AGENT_JOB,
    { system: agentSystem(input.persona), prompt: userPrompt(account, input.candidates, input.notes, input.now, input.persona.name), schema: TRIAGE_SCHEMA, model: a.run.model },
    meta,
  );
  await host.saveRun({ id: runId, owner_email: owner, account_email: account, skill: "triage", engine: "api", model: a.ref, prompt_version: TRIAGE_AGENT_VERSION, status: "queued", calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0, job_id: job });
  return job;
}

// The agent's pass ended (lib/agentjob.ts): the batch it proposed (already checked), or why it
// stopped, as the inbox's last run, with what its calls cost.
export async function finishAgentPass(
  owner: string,
  account: string,
  meta: Pick<AgentJobMeta, "candidates" | "started" | "label">,
  picked: Batch | null,
  spend: { input: number; output: number; costUsd: number },
  error?: string,
): Promise<RunResult> {
  const result: RunResult = { at: meta.started || Date.now(), candidates: meta.candidates?.length || 0, items: 0, costUsd: spend.costUsd, model: meta.label };
  if (error || !picked) result.error = error || "The agent stopped before it finished";
  else {
    try {
      result.items = picked.items.length;
      result.proposalId = await saveBatch(owner, await mailboxFor(owner, account), picked, meta.label);
    } catch (e) {
      result.error = ownWordsOnly(e);
    }
  }
  await q("update autotriage_settings set last_result = $3::jsonb where owner_email = $1 and account_email = $2", [owner, account, JSON.stringify(result)]);
  await q(
    "insert into autotriage_runs (id, owner_email, account_email, model, candidates, items, proposal_id, input_tokens, output_tokens, cost_usd, error) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    [randomBytes(8).toString("base64url"), owner, account, TRIAGE_AGENT_REF, result.candidates, result.items, result.proposalId || null, spend.input, spend.output, spend.costUsd, result.error || null],
  );
  return result;
}

// The worker's answer to a triage job (lib/jobresult.ts): read like the API's, stored as one batch,
// and recorded as the inbox's last run. Throws when the answer can't be used.
export async function finishTriageJob(owner: string, account: string, meta: { candidates?: Candidate[]; started?: number }, raw: unknown, label: string): Promise<RunResult> {
  const candidates = meta.candidates || [];
  const result: RunResult = { at: meta.started || Date.now(), candidates: candidates.length, items: 0, costUsd: 0, model: label };
  try {
    const remind = await getSettings(owner);
    const picked = readModelItems(raw, candidates, (w) => parseWhen(w, Date.now(), remind)?.at);
    result.items = picked.items.length;
    if (picked.items.length) result.proposalId = await saveBatch(owner, await mailboxFor(owner, account), picked, label);
  } catch (e) {
    result.error = ownWordsOnly(e);
  }
  await q("update autotriage_settings set last_result = $3::jsonb where owner_email = $1 and account_email = $2", [owner, account, JSON.stringify(result)]);
  await q("insert into autotriage_runs (id, owner_email, account_email, model, candidates, items, proposal_id, error) values ($1, $2, $3, $4, $5, $6, $7, $8)", [
    randomBytes(8).toString("base64url"),
    owner,
    account,
    "worker",
    result.candidates,
    result.items,
    result.proposalId || null,
    result.error || null,
  ]);
  if (result.error) throw new Error(result.error);
  return result;
}

// A triage job the worker couldn't do: the inbox's last run says why.
export async function failTriageJob(owner: string, account: string, error: string, label: string): Promise<void> {
  const r = await q<{ last_result: RunResult | string | null }>("select last_result from autotriage_settings where owner_email = $1 and account_email = $2", [owner, account]);
  const last = typeof r[0]?.last_result === "string" ? (JSON.parse(r[0].last_result) as RunResult) : r[0]?.last_result;
  const result: RunResult = { at: last?.at || Date.now(), candidates: last?.candidates || 0, items: 0, costUsd: 0, model: label, error };
  await q("update autotriage_settings set last_result = $3::jsonb where owner_email = $1 and account_email = $2", [owner, account, JSON.stringify(result)]);
}

// An agent's scheduled pass (propose_actions with auto_run): recorded like a server run, at no cost
// to Sterling Mail, so the next triage_candidates starts from here.
// `record` false: the caller records the agent's run itself (with its prompt version, lib/skilltools.ts).
export async function markAgentRun(owner: string, account: string, label: string, items: number, proposalId: string | null, record = true): Promise<void> {
  const result: RunResult = { at: Date.now(), candidates: items, items, proposalId: proposalId || undefined, costUsd: 0, model: label };
  await q(
    `insert into autotriage_settings (owner_email, account_email, enabled, model, last_run_at, last_result) values ($1, $2, true, $4, now(), $3::jsonb)
     on conflict (owner_email, account_email) do update set last_run_at = now(), last_result = $3::jsonb`,
    [owner, account, JSON.stringify(result), DEFAULT_MODEL],
  );
  await q("insert into autotriage_runs (id, owner_email, account_email, model, candidates, items, proposal_id) values ($1, $2, $3, $4, $5, $6, $7)", [
    randomBytes(8).toString("base64url"),
    owner,
    account,
    label,
    items,
    items,
    proposalId,
  ]);
  // The agent engine ran the triage skill; what the owner does with the batch is counted on this row.
  if (record) await recordAgentRun(owner, account, "triage", label, { resultId: proposalId, items });
}

// A scheduled agent pass takes the inbox once (AGENT_CLAIM_SQL); false: someone else already did.
export async function claimAgentRun(owner: string, account: string, lastRunAt: number | null): Promise<boolean> {
  const r = await q(AGENT_CLAIM_SQL, [owner, account, lastRunAt == null ? null : new Date(lastRunAt)]);
  return r.length > 0;
}
