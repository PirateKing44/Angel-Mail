import { apiError, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { validOutgoing } from "@/lib/compose.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { infoOf, listScheduled, rowOf, scheduleSend } from "@/lib/scheduledsends.ts";

// Saving the draft can read and write files.
export const maxDuration = 120;

// Send later (roadmap UI.14): this inbox's scheduled emails (the Scheduled folder lists the same rows
// through /api/threads?folder=scheduled).
export async function GET() {
  try {
    const owner = await requireEmail();
    const box = await mailbox();
    const list = await listScheduled(owner, (await box.me()).email);
    return Response.json({ scheduled: list.map((s) => ({ ...infoOf(s), draftId: s.draftId, row: rowOf(s) })) });
  } catch (e) {
    return apiError(e);
  }
}

// Schedules the composer's email: { ...the email as /api/send takes it, at: ms, via?: "iphone",
// review?: an Agent drafts item id }. It is saved as a Gmail draft and goes out at `at` through the one
// send path, as the owner. With `review`, the agent's draft is decided as scheduled (only here, in the
// owner's session: agents can't schedule).
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    await rateLimit("send", owner);
    const body = (await req.json()) as Record<string, unknown>;
    const mail = validOutgoing(body);
    const s = await scheduleSend(owner, await mailbox(), mail, Number(body.at), body.via === "iphone" ? "iphone" : "web", typeof body.review === "string" && body.review ? body.review : undefined);
    return Response.json({ ok: true, scheduled: infoOf(s), draftId: s.draftId, attachments: s.mail.attachments ?? [] });
  } catch (e) {
    return apiError(e);
  }
}
