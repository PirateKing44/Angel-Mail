import { after } from "next/server";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { activeAccount } from "@/lib/accounts.ts";
import { mailbox } from "@/lib/mail.ts";
import { logActions } from "@/lib/learning.ts";
import { createUnsubscribe, finishUnsubscribe, getUnsubscribe, listUnsubscribes, runUnsubscribe, UNDO_GRACE_MS } from "@/lib/unsubscribe.ts";
import { log } from "@/lib/log.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The background work can include a headless browser on the sender's page (lib/unsubclick.ts).
export const maxDuration = 120;

const owner = async () => (isDemo() ? DEMO_OWNER : await requireEmail());
const later = (fn: () => Promise<unknown>) => after(() => fn().catch((e) => log.error("unsubscribe", e)));

// GET: recent unsubscribes and their status.
export async function GET() {
  try {
    return Response.json({ unsubscribes: await listUnsubscribes(await owner(), { limit: 100 }) });
  } catch (e) {
    return apiError(e);
  }
}

// POST { threadId }: ⌘D. Marks the thread Done under Unsubscribed now; unsubscribes a few seconds
// later (so Undo can still cancel), in the background.
// POST { id, retry: true }: try again.  POST { id, done: true | false, note }: the owner reports a page
// they handled themselves.
export async function POST(req: Request) {
  try {
    const me = await owner();
    const b = (await req.json()) as { threadId?: string; id?: string; retry?: boolean; done?: boolean; note?: string };
    if (b.id) {
      const u = await getUnsubscribe(me, String(b.id));
      if (!u) return Response.json({ error: "Not found" }, { status: 404 });
      if (typeof b.done === "boolean") return Response.json({ unsubscribe: await finishUnsubscribe(me, u.id, b.done, String(b.note || (b.done ? "Unsubscribed by hand." : "")), "manual") });
      if (b.retry) {
        const { q } = await import("@/lib/db.ts");
        await q("update unsubscribes set status = 'working', auto_tries = 0, auto_at = null, updated_at = now() where id = $1 and owner_email = $2", [u.id, me]);
        later(() => runUnsubscribe(me, u.id));
        return Response.json({ unsubscribe: { ...u, status: "working" } });
      }
      return Response.json({ unsubscribe: u });
    }
    const threadId = String(b.threadId || "");
    if (!threadId) return Response.json({ error: "threadId required" }, { status: 400 });
    const account = isDemo() ? DEMO_OWNER : await activeAccount();
    const box = await mailbox();
    await box.act([threadId], "unsubscribe");
    const id = await createUnsubscribe(me, account, threadId);
    after(() => logActions(me, box, [threadId], "unsubscribe", "app"));
    later(async () => {
      await new Promise((r) => setTimeout(r, UNDO_GRACE_MS));
      await runUnsubscribe(me, id);
    });
    return Response.json({ id, startsInMs: UNDO_GRACE_MS });
  } catch (e) {
    return apiError(e);
  }
}
