import { apiError } from "@/lib/auth.ts";
import { asWorker } from "@/lib/workerauth.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { saveHeartbeat } from "@/lib/workers.ts";

// A worker says it is here and what it can run (host, Claude Code installed and signed in or not):
// when it starts, every 15 minutes, and every minute while a job runs. Answers whether it is switched on.
export async function POST(req: Request) {
  try {
    await rateLimitIp("jobs", req);
    return await asWorker(req, async (w) => {
      await saveHeartbeat(w.workerId, await req.json().catch(() => ({})));
      return Response.json({ ok: true, enabled: w.enabled, label: w.label });
    });
  } catch (e) {
    return apiError(e);
  }
}
