import "server-only";
import { after } from "next/server";
import { appUrl } from "./google.ts";
import { log } from "./log.ts";

// Wakes the runner for server jobs (lib/agentjob.ts) after one is queued or a stretch yielded.
// On Vercel the work needs a function of its own that may run 300 s: POST /api/jobs/run with the
// cron secret, which answers at once and runs the job after its response. Anywhere else (a long-lived
// server: Docker, `next start`, the dev server) it runs here, in the background; the built-in
// runner's minute tick (lib/scheduler.ts) also picks up anything left waiting. Never throws.

export function kickAgentJobs(): void {
  const work = async () => {
    try {
      const secret = process.env.CRON_SECRET || "";
      if (process.env.VERCEL && secret) {
        const res = await fetch(`${appUrl()}/api/jobs/run`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, redirect: "error", signal: AbortSignal.timeout(20_000) });
        if (!res.ok) log.warn("agent jobs kick", { status: res.status });
        return;
      }
      // Imported here so the agent's tools (lib/agent.ts) don't load with everything that queues a job.
      const { runAgentJobs } = await import("./agentjob.ts");
      await runAgentJobs();
    } catch (e) {
      log.error("agent jobs kick", e);
    }
  };
  // Inside a request, after its response (Vercel keeps the function alive for it); else at once.
  try {
    after(work);
  } catch {
    void work();
  }
}
