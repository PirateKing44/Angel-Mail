import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, voiceTask } from "@/lib/scheduler.ts";

export const maxDuration = 300;

// Vercel cron (vercel.json, lib/schedule.ts): the voice bible for every studied inbox where it is
// configured (the similarity index of sent replies, and the weekly voice profile per kind of
// contact). Elsewhere the built-in runner calls the same task. Vercel sends
// `Authorization: Bearer $CRON_SECRET`; without the secret set, it refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("voice", voiceTask)) });
  } catch (e) {
    log.error("cron voice", e);
    return Response.json({ error: "Voice update failed" }, { status: 500 });
  }
}
