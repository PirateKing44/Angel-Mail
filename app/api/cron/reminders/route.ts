import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, reminderTask } from "@/lib/scheduler.ts";

export const maxDuration = 60;

// Vercel cron (vercel.json, lib/schedule.ts): brings back every conversation whose reminder is due, for
// all owners and inboxes, and clears old composer uploads. Elsewhere the built-in runner calls the same
// task. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("reminders", reminderTask)) });
  } catch (e) {
    log.error("cron reminders", e);
    return Response.json({ error: "Reminder check failed" }, { status: 500 });
  }
}
