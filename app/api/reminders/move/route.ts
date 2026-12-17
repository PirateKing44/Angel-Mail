import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { logActions } from "@/lib/learning.ts";
import { inboxFollowUps, moveToFollowUp } from "@/lib/reminders.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The one-time move (Settings → Reminders): conversations in the Inbox only because a follow-up
// reminder brought them back before the Follow up folder existed. GET counts them and changes
// nothing; POST moves them into Follow up (`undo: true` puts the same ids back in the Inbox).
export const maxDuration = 120;

export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const { threads, complete } = await inboxFollowUps(owner, await mailbox(), 80_000);
    return Response.json({ count: threads.length, complete, ids: threads.map((t) => t.id), sample: threads.slice(0, 5).map((t) => ({ id: t.id, subject: t.subject, date: t.returnedAt })) });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const body = (await req.json()) as { ids?: unknown; undo?: boolean };
    const asked = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 1000) : [];
    if (!asked.length) return Response.json({ error: "Bad request" }, { status: 400 });
    const box = await mailbox();
    // Ten at a time with a pause, as the Inbox cleanup does; what is left is returned for the next call.
    const stopAt = Date.now() + 90_000;
    const handled: string[] = [];
    let i = 0;
    for (; i < asked.length && Date.now() < stopAt; i += 10) {
      const chunk = asked.slice(i, i + 10);
      let ids = chunk;
      if (!body.undo) {
        // Only what still waits now, by the same rule as the count: an answer that came in since
        // keeps its conversation in the Inbox.
        const { threads } = await inboxFollowUps(owner, box, 60_000, chunk);
        ids = threads.map((t) => t.id);
      }
      if (ids.length) await moveToFollowUp(box, ids, !!body.undo);
      handled.push(...ids);
      if (i + 10 < asked.length) await new Promise((r) => setTimeout(r, 1000));
    }
    await logActions(owner, box, handled, body.undo ? "undone" : "done", "app");
    return Response.json({ ok: true, ids: handled, remaining: asked.slice(i) });
  } catch (e) {
    return apiError(e);
  }
}
