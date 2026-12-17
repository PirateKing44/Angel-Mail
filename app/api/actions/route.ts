import { after } from "next/server";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { logActions } from "@/lib/learning.ts";
import { clearFollowUps, reopenFollowUps } from "@/lib/reminders.ts";
import type { ThreadAction } from "@/lib/types.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

const ACTIONS: ThreadAction[] = ["done", "undone", "star", "unstar", "read", "unread", "trash", "untrash", "spam", "unspam", "resubscribe", "followup"];
// These take a conversation out of the Follow up folder too.
const LEAVES_FOLLOW_UP: ThreadAction[] = ["done", "trash", "spam"];

export async function POST(req: Request) {
  try {
    const { ids, action } = (await req.json()) as { ids: string[]; action: ThreadAction };
    if (!Array.isArray(ids) || !ids.length || !ACTIONS.includes(action)) return Response.json({ error: "Bad request" }, { status: 400 });
    const box = await mailbox();
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const list = ids.slice(0, 100).map(String);
    await box.act(list, action);
    // Done takes the "Follow up" label off in Gmail itself (lib/gmail.ts act); the count follows.
    if (LEAVES_FOLLOW_UP.includes(action)) await clearFollowUps((await box.me()).email, list, action === "done" ? "Done" : action === "trash" ? "Trashed" : "Marked as spam");
    // Undo of Done in Follow up: back in the folder.
    if (action === "followup") await reopenFollowUps((await box.me()).email, list);
    // The action log (lib/learning.ts), after the response.
    after(() => logActions(owner, box, list, action === "followup" ? "undone" : (action as Exclude<ThreadAction, "followup" | "unfollowup">), "app"));
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
