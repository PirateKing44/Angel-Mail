import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, sendLaterTask } from "@/lib/scheduler.ts";

// A minute: a send with files can take a while, and the next run starts a minute later anyway.
export const maxDuration = 60;

// Vercel cron (vercel.json, lib/schedule.ts), every 5 minutes: Send later's emails whose time has come go
// out (lib/scheduledsends.ts). Elsewhere the built-in runner calls the same task. Vercel sends
// `Authorization: Bearer $CRON_SECRET`; without the secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("sendlater", sendLaterTask)) });
  } catch (e) {
    log.error("cron sendlater", e);
    return Response.json({ error: "Send later check failed" }, { status: 500 });
  }
}
