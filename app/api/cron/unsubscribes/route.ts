import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, unsubscribeTask } from "@/lib/scheduler.ts";

export const maxDuration = 300;

// Vercel cron (vercel.json, lib/schedule.ts): presses the button on every sender's page still waiting
// for a click, for all owners. Elsewhere the built-in runner calls the same task. Needs
// `Authorization: Bearer $CRON_SECRET`.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("unsubscribes", unsubscribeTask)) });
  } catch (e) {
    log.error("cron unsubscribes", e);
    return Response.json({ error: "Unsubscribe check failed" }, { status: 500 });
  }
}
