import { log } from "@/lib/log.ts";
import { timingSafeEqual } from "node:crypto";
import { cronRun, autotriageTask } from "@/lib/scheduler.ts";

export const maxDuration = 300;

// Vercel cron (vercel.json, three times a day; lib/schedule.ts): auto triage for every inbox that is on
// and due, then proposal housekeeping, then learning (lib/scheduler.ts autotriageTask). Elsewhere the
// built-in runner calls the same task. Needs `Authorization: Bearer $CRON_SECRET`.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const got = req.headers.get("authorization") || "";
  const want = `Bearer ${secret}`;
  if (!secret || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  try {
    return Response.json({ ok: true, ...(await cronRun("autotriage", autotriageTask)) });
  } catch (e) {
    log.error("cron autotriage", e);
    return Response.json({ error: "Auto triage failed" }, { status: 500 });
  }
}
