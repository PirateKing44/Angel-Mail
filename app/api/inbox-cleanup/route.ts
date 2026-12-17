import { apiError, HttpError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox, type MailProvider } from "@/lib/mail.ts";
import { logActions } from "@/lib/learning.ts";
import { isSentClutter } from "@/lib/inboxrules.ts";
import { lastReturned } from "@/lib/reminders.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The one-time Inbox cleanup (Settings → Inbox): conversations that sit in the Inbox only because
// the owner's own email is the newest in them. GET counts them and changes nothing; POST marks them done
// (`undo: true` puts the same ids back). Gmail throttles long runs of reads, so both work in slices
// inside a time budget and say where to carry on.
export const maxDuration = 120;

// One slice: what is clutter among the conversations read, and where to carry on (`next`).
async function clutter(box: MailProvider, from = 0) {
  const page = await box.sentInInbox(from);
  const account = (await box.me()).email;
  const back = await lastReturned(account, page.threads.map((r) => r.id));
  return { found: page.threads.filter((r) => isSentClutter(r.messages, back.get(r.id))), next: page.next, total: page.total };
}

// ?from=N carries on from where the previous slice stopped; the page adds the slices up.
export async function GET(req: Request) {
  try {
    if (!isDemo()) await requireEmail();
    const from = Number(new URL(req.url).searchParams.get("from")) || 0;
    const { found, next, total } = await clutter(await mailbox(), from);
    const newest = (r: (typeof found)[number]) => Math.max(...r.messages.map((m) => m.date));
    const sample = [...found].sort((a, b) => newest(b) - newest(a)).slice(0, 5).map((r) => ({ id: r.id, subject: r.subject, date: newest(r) }));
    return Response.json({ count: found.length, ids: found.map((r) => r.id), sample, next, total });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const body = (await req.json()) as { ids?: unknown; undo?: boolean };
    const asked = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 5000) : [];
    if (!asked.length) return Response.json({ error: "Bad request" }, { status: 400 });
    const box = await mailbox();
    // Five at a time with a pause, inside the time budget, so a big cleanup stays under Gmail's rate
    // limit; whatever is left (time ran out, or Gmail refused) is returned and the page runs it again.
    const stopAt = Date.now() + 80_000;
    const handled: string[] = [];
    let i = 0;
    for (; i < asked.length && Date.now() < stopAt; i += 5) {
      const chunk = asked.slice(i, i + 5);
      try {
        let ids = chunk;
        if (!body.undo) {
          // Only what is still clutter now: an answer that came in since the count keeps its conversation.
          const now = await box.summaries(chunk);
          ids = now.filter((t) => t.inInbox && t.lastFromMe).map((t) => t.id);
        }
        if (ids.length) await box.act(ids, body.undo ? "undone" : "done");
        handled.push(...ids);
      } catch (e) {
        if (e instanceof HttpError && e.status === 429) break;
        throw e;
      }
      if (i + 5 < asked.length) await new Promise((r) => setTimeout(r, 1500));
    }
    await logActions(owner, box, handled, body.undo ? "undone" : "done", "app");
    return Response.json({ ok: true, ids: handled, remaining: asked.slice(i) });
  } catch (e) {
    return apiError(e);
  }
}
