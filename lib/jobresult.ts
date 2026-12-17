import "server-only";
import { ownWordsOnly } from "./errors.ts";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { CLAIM_FINISH_SQL, SETTLE_SQL, type Skill } from "./jobs.ts";
import { failJob } from "./workers.ts";
import { finishDraft, settleDraft } from "./voicedraft.ts";
import type { FactSources } from "./factcheck.ts";
import { identityFailed, saveIdentity } from "./learning.ts";
import { failTriageJob, finishTriageJob } from "./autorun.ts";
import type { Candidate } from "./autotriage.ts";
import { settleJobRun } from "./skillhost.ts";
import { jobIn, jobOut } from "./stored.ts";

// A worker's answer to a job (POST /api/jobs/:id/result). The answer is only JSON the model wrote
// against the job's schema: each skill checks it the way the API path does (cleanDraft, cleanIdentity,
// readModelItems) before anything is kept. Nothing here sends: a draft goes back to the composer, a
// profile into "How you use email", a triage pass into Agent proposals.

export type WorkerAnswer = { ok: true; json: unknown; engine: "claude" | "codex" } | { ok: false; error: string; retry: boolean };

const engineName = (e: "claude" | "codex") => (e === "codex" ? "Codex" : "Claude Code");

export async function answerJob(worker: { workerId: string; label: string }, id: string, a: WorkerAnswer): Promise<{ status: string }> {
  const label = `${a.ok ? engineName(a.engine) : "Claude Code"} on ${worker.label}`;
  if (!a.ok) {
    const r = await failJob(worker.workerId, id, a.error, a.retry);
    if (!r) throw new HttpError(409, "This job isn't yours to answer any more.");
    if (r.status === "failed") {
      await failed(r.skill, r.owner_email, r.account_email, a.error, label);
      await settleJobRun(id, false);
    }
    return { status: r.status };
  }
  const c = await q<{ owner_email: string; account_email: string; skill: Skill; meta: unknown }>(CLAIM_FINISH_SQL, [id, worker.workerId]);
  if (!c[0]) throw new HttpError(409, "This job isn't yours to answer any more.");
  const { owner_email: owner, account_email: account, skill } = c[0];
  const meta = (jobOut<Record<string, unknown>>(c[0].meta) || {}) as Record<string, unknown>;
  try {
    let result: unknown;
    let outcome: { resultId?: string | null; items?: number; outcome?: string } = {};
    if (skill === "draft") {
      // The same checks as the API path, with the sources the job carried (jobs queued before M2.5
      // have none: the format check only).
      const sources = (meta.check as FactSources | undefined) || null;
      const checked = finishDraft(a.json, { model: label, examples: Number(meta.examples) || 0, usedVoice: !!meta.usedVoice }, { sources, name: String(meta.name || "") });
      result = await settleDraft(owner, account, checked, sources);
    }
    else if (skill === "profile") {
      const id = await saveIdentity(owner, account, a.json, label, Number(meta.emailsRead) || 0, new Set(Array.isArray(meta.known) ? (meta.known as string[]) : []));
      result = { saved: true, people: id.people?.length || 0 };
      outcome = { items: id.people?.length || 0, outcome: "saved" };
    } else {
      const r = await finishTriageJob(owner, account, meta as { candidates?: Candidate[]; started?: number }, a.json, label);
      result = { proposalId: r.proposalId || null, items: r.items };
      outcome = { resultId: r.proposalId || null, items: r.items };
    }
    await q(SETTLE_SQL, [id, "done", jobIn.json(result), null]);
    await q("update api_tokens set last_job_at = now() where id = $1", [worker.workerId]);
    await settleJobRun(id, true, outcome);
    return { status: "done" };
  } catch (e) {
    const msg = ownWordsOnly(e).slice(0, 300);
    await q(SETTLE_SQL, [id, "failed", null, msg]);
    await settleJobRun(id, false);
    // The triage path already recorded its own error on the inbox.
    if (skill === "profile") await identityFailed(owner, account, msg);
    return { status: "failed" };
  }
}

async function failed(skill: Skill, owner: string, account: string, error: string, label: string) {
  if (skill === "profile") await identityFailed(owner, account, error);
  if (skill === "triage") await failTriageJob(owner, account, error, label);
}
