import { apiError } from "@/lib/auth.ts";
import { asWorker } from "@/lib/workerauth.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { answerJob } from "@/lib/jobresult.ts";

// The worker's answer to a job it claimed: { ok: true, json, engine } with what the model wrote, or
// { ok: false, error, retry }. Only the worker holding the claim may answer, once.
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await rateLimitIp("jobs", req);
    return await asWorker(req, async (w) => {
      const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const id = (await ctx.params).id;
      const a =
        b.ok === true
          ? { ok: true as const, json: b.json, engine: b.engine === "codex" ? ("codex" as const) : ("claude" as const) }
          : { ok: false as const, error: String(b.error || "The worker couldn't finish this.").slice(0, 300), retry: b.retry === true };
      return Response.json(await answerJob(w, id, a));
    });
  } catch (e) {
    return apiError(e);
  }
}
