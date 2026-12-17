import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, retentionTask } from "@/lib/scheduler.ts";

// A big backlog is cleared over several days (lib/forever.ts RULE_DAILY_MAX), within this budget.
export const maxDuration = 300;

// Vercel cron (vercel.json, lib/schedule.ts), daily: every retention rule that is on and due deletes
// the mail it names, forever (lib/forever-server.ts). Elsewhere the built-in runner calls the same
// task. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("retention", retentionTask)) });
  } catch (e) {
    log.error("cron retention", e);
    return Response.json({ error: "Retention rules failed" }, { status: 500 });
  }
}
