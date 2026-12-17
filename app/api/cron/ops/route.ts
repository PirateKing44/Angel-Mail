import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, opsTask } from "@/lib/scheduler.ts";

export const maxDuration = 60;

// Vercel cron (vercel.json, lib/schedule.ts): deletes audit events older than a year and runs the
// alert check (lib/alerts.ts; posts only when ALERT_WEBHOOK_URL is set). Elsewhere the built-in runner
// calls the same task every 15 minutes. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the
// secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("ops", opsTask)) });
  } catch (e) {
    log.error("cron ops", e);
    return Response.json({ error: "Ops check failed" }, { status: 500 });
  }
}
