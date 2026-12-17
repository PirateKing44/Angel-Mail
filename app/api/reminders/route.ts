import { after } from "next/server";
import { apiError, HttpError, requireEmail } from "@/lib/auth.ts";
import { logActions } from "@/lib/learning.ts";
import { mailbox } from "@/lib/mail.ts";
import { cancelReminder, info, setReminder } from "@/lib/reminders.ts";
import { cleanChoice } from "@/lib/remind.ts";

// H ("Remind me") on a conversation: set or replace its reminder. A conversation in the Inbox leaves
// it until then; `undo` puts it back.
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    const box = await mailbox();
    const b = (await req.json()) as { threadId?: string; at?: number | null; condition?: string };
    const threadId = String(b.threadId || "");
    const choice = cleanChoice({ at: b.at, condition: b.condition });
    if (!threadId || !choice || "off" in choice) throw new HttpError(400, "Pick a time");
    if (choice.at !== null && choice.at < Date.now() - 60_000) throw new HttpError(400, "That time has passed");
    const meta = await box.threadMeta(threadId);
    if (!meta) throw new HttpError(404, "Conversation not found");
    const me = (await box.me()).email.toLowerCase();
    const last = meta.messages[meta.messages.length - 1];
    const recipients = last.fromMe ? [...last.to, ...last.cc] : [last.from];
    const r = await setReminder({
      owner,
      account: me,
      threadId,
      subject: meta.subject,
      recipients: recipients.filter((p) => p.email.toLowerCase() !== me),
      at: choice.at,
      condition: choice.condition,
      auto: false,
    });
    if (meta.inInbox) await box.act([threadId], "done");
    // Remind me again on a follow-up: it waits again, out of the Follow up folder.
    if (r.leftFollowUp) await box.act([threadId], "unfollowup");
    after(() => logActions(owner, box, [threadId], "remind", "app"));
    return Response.json({ ok: true, reminder: info(r), movedOut: meta.inInbox, leftFollowUp: r.leftFollowUp });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const owner = await requireEmail();
    const box = await mailbox();
    const url = new URL(req.url);
    const threadId = url.searchParams.get("threadId") || "";
    if (!threadId) throw new HttpError(400, "Which conversation?");
    const n = await cancelReminder(owner, (await box.me()).email, threadId);
    if (url.searchParams.get("restore") === "1") await box.act([threadId], "undone");
    return Response.json({ ok: true, cancelled: n });
  } catch (e) {
    return apiError(e);
  }
}
