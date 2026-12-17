import { apiError } from "@/lib/auth.ts";
import { asWorker } from "@/lib/workerauth.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { nextJob } from "@/lib/workers.ts";
import { MAX_WAIT_S, SKILLS, type Skill } from "@/lib/jobs.ts";

// A worker's long wait for its next job (lib/jobs.ts): ?wait=50 (seconds, at most 50) and
// ?skills=draft,profile,triage. Returns { job } as soon as one is claimed for it, or { job: null }.
// Switched off in Settings: { job: null, enabled: false } at once, and the worker waits longer.
export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    await rateLimitIp("jobs", req);
    return await asWorker(req, async (w) => {
      if (!w.enabled) return Response.json({ job: null, enabled: false });
      const u = new URL(req.url);
      const wait = Math.min(MAX_WAIT_S, Math.max(0, Number(u.searchParams.get("wait")) || 0));
      const asked = (u.searchParams.get("skills") || SKILLS.join(",")).split(",").filter((s): s is Skill => (SKILLS as string[]).includes(s));
      const job = await nextJob(w.owner, w.workerId, asked.length ? asked : SKILLS, wait * 1000, req.signal);
      return Response.json({ job, enabled: true });
    });
  } catch (e) {
    return apiError(e);
  }
}
