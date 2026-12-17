import { after } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { log } from "@/lib/log.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { apiError } from "@/lib/auth.ts";
import { runAgentJobs } from "@/lib/agentjob.ts";

// The server's job runner on Vercel (roadmap M2.7, lib/agentjob.ts): woken by lib/agentkick.ts when
// an agent's triage pass is queued or a stretch ran out of time. Answers 202 at once and runs the
// waiting stretches after the response, within this function's 300 s (each stops at 240 s and saves
// where it is). Needs `Authorization: Bearer $CRON_SECRET`, like the cron routes.
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    await rateLimitIp("jobs", req);
  } catch (e) {
    return apiError(e);
  }
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  after(() =>
    runAgentJobs()
      .then((r) => log.info("agent jobs", r))
      .catch((e) => log.error("agent jobs", e)),
  );
  return Response.json({ ok: true }, { status: 202 });
}
