import { HttpError, apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { waitForJob } from "@/lib/workers.ts";
import { MAX_WAIT_S } from "@/lib/jobs.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The owner's long wait on a job they started (Draft for me on the iPhone or in a browser): ?wait=50
// (seconds, at most 50; the iPhone asks for 25). Returns { status, result | error } once it is done or
// failed, else { status: "waiting" | "running" } when the wait runs out; ask again.
export const maxDuration = 60;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await rateLimitIp("jobs", req);
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const wait = Math.min(MAX_WAIT_S, Math.max(0, Number(new URL(req.url).searchParams.get("wait")) || 0));
    const v = await waitForJob(owner, (await ctx.params).id, wait * 1000, req.signal);
    if (!v) throw new HttpError(404, "No such job");
    return Response.json(v);
  } catch (e) {
    return apiError(e);
  }
}
