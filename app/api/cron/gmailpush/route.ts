import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, gmailPushTask } from "@/lib/scheduler.ts";

export const maxDuration = 300;

// Vercel cron (vercel.json, lib/schedule.ts): renews the Gmail push watch of every linked inbox and
// reads any inbox still waiting in the push queue (lib/push.ts); nothing unless push is configured.
// Elsewhere the built-in runner calls the same task. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("gmailpush", gmailPushTask)) });
  } catch (e) {
    log.error("cron gmailpush", e);
    return Response.json({ error: "Gmail push task failed" }, { status: 500 });
  }
}
