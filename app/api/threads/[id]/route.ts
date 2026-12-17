import { apiError } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { readStatusByMessage } from "@/lib/store.ts";
import { remindersFor } from "@/lib/reminders.ts";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const box = await mailbox();
    const thread = await box.thread(id);
    const me = (await box.me()).email;
    const [status, reminders] = await Promise.all([readStatusByMessage([id], [me]), remindersFor(me, [id])]);
    return Response.json({ thread, status, reminder: reminders[id] || null });
  } catch (e) {
    return apiError(e);
  }
}
