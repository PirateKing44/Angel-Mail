import { HttpError, apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { waitForJob } from "@/lib/workers.ts";
import { mailbox } from "@/lib/mail.ts";
import { draftInVoice, finishMacDraft, prepareDraft, type DraftRequest } from "@/lib/voicedraft.ts";
import { MAC_MODEL, type DraftMode } from "@/lib/voice.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Draft for me (⌘J): writes the email in the owner's voice for the composer, which saves it as a
// draft like anything typed. Nothing is sent. The owner's session only.
// POST { mode, threadId, to, subject, notes, queue: true }: the draft (API key or demo), or { job, worker }
// when a worker writes it (the client then long-waits on GET /api/jobs/:job), or 503 saying who could.
// Without queue (iPhone builds from before the worker) the worker's draft is waited for here, up to 20 s (their requests time out at 30 s).
// POST { action: "prepare", … }: the prompt, for the Mac app to run with Claude Code itself.
// POST { action: "finish", draft, examples, usedVoice, check }: what Claude Code wrote, checked (format,
// then facts against the sources `check` carries back from prepare), as HTML.
export const maxDuration = 60;

const MODES: DraftMode[] = ["new", "reply", "replyAll", "forward", "draft"];
const owner = async () => (isDemo() ? DEMO_OWNER : await requireEmail());

function readRequest(b: Record<string, unknown>): DraftRequest {
  const to = (Array.isArray(b.to) ? b.to : [])
    .map((p) => (p && typeof p === "object" ? (p as { name?: unknown; email?: unknown }) : {}))
    .map((p) => ({ name: String(p.name ?? "").slice(0, 120), email: String(p.email ?? "").trim().toLowerCase().slice(0, 200) }))
    .filter((p) => p.email.includes("@"))
    .slice(0, 20);
  return {
    mode: MODES.includes(b.mode as DraftMode) ? (b.mode as DraftMode) : "new",
    threadId: typeof b.threadId === "string" && b.threadId ? b.threadId : undefined,
    to,
    subject: String(b.subject ?? "").slice(0, 500),
    notes: String(b.notes ?? ""),
  };
}

export async function POST(req: Request) {
  try {
    const me = await owner();
    await rateLimit("draft", me);
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const box = await mailbox();
    const account = (await box.me()).email.toLowerCase();
    if (b.action === "finish") return Response.json(await finishMacDraft(me, account, b.draft, { model: MAC_MODEL, examples: Number(b.examples) || 0, usedVoice: !!b.usedVoice }, b.check));
    if (b.action === "prepare") {
      const p = await prepareDraft(me, account, box, readRequest(b));
      return Response.json({ system: p.system, prompt: p.prompt, schema: p.schema, examples: p.examples, usedVoice: p.usedVoice, check: p.check });
    }
    const r = await draftInVoice(me, account, box, readRequest(b));
    if ("job" in r && b.queue !== true) {
      const v = await waitForJob(me, r.job, 20_000, req.signal);
      if (v?.status === "done") return Response.json({ ...(v.result as object), aiDraftRunId: r.runId });
      if (v?.status === "failed") throw new HttpError(503, `${r.worker} couldn't write it: ${v.error}`);
    }
    return Response.json(r);
  } catch (e) {
    return apiError(e);
  }
}
