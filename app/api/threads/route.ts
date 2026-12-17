import { after } from "next/server";
import { apiError, requireEmail } from "@/lib/auth.ts";
import { syncSoon } from "@/lib/learning.ts";
import { watchSoon } from "@/lib/push.ts";
import { mailbox } from "@/lib/mail.ts";
import { readStatusByThread } from "@/lib/store.ts";
import { cancelAnswered, followUpCount, info, leaveFollowUp, listFollowUps, listReminders, recentlyReturned, remindersFor, runDueSoon, waitingOn } from "@/lib/reminders.ts";
import { itemsForDrafts } from "@/lib/pending.ts";
import { listScheduled, rowOf, scheduledCount, scheduledForDrafts, sendDueSoon } from "@/lib/scheduledsends.ts";
import { FOLDERS, type Folder, type ThreadSummary } from "@/lib/types.ts";
import { log } from "@/lib/log.ts";
import { demoResetSoon } from "@/lib/publicdemoserver.ts";

// Opening the Inbox can also take a learning step after the response (lib/learning.ts syncSoon),
// which may include writing the profile of who the owner is: allow for it.
export const maxDuration = 120;

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const folder = (url.searchParams.get("folder") || "inbox") as Folder;
    if (!FOLDERS.some((f) => f.id === folder)) return Response.json({ error: "Unknown folder" }, { status: 400 });
    const search = url.searchParams.get("q") || undefined;
    const page = url.searchParams.get("page") || undefined;
    // A search looks in `folder` (lib/searchscope.ts); `everywhere=1` with folder=all adds Spam and Trash.
    const everywhere = !!search && folder === "all" && url.searchParams.get("everywhere") === "1";
    await demoResetSoon();
    const box = await mailbox();
    const owner = await requireEmail();
    const account = (await box.me()).email;

    // Reminders: conversations with a reminder still waiting, soonest first (someday last).
    if (folder === "reminders" && !search) {
      await cancelAnswered(owner, account).catch(() => 0);
      const waiting = await listReminders(owner, { account });
      const rows = await box.summaries(waiting.map((r) => r.threadId));
      const byId = new Map(rows.map((t) => [t.id, t]));
      const threads = waiting.filter((r) => byId.has(r.threadId)).map((r) => ({ ...byId.get(r.threadId)!, reminder: info(r) }));
      return Response.json({ threads, status: await readStatusByThread(threads.map((t) => t.id)) });
    }

    // Scheduled (Send later): emails still to go, soonest first, and any that didn't go, from the table.
    if (folder === "scheduled" && !search) {
      await sendDueSoon(owner).catch((e) => log.error("send later", e));
      const threads = (await listScheduled(owner, account)).map(rowOf);
      return Response.json({ threads, status: {}, scheduled: threads.length });
    }

    // Follow up: "if no reply" reminders that came back, newest first, with who it's waiting on.
    if (folder === "followup" && !search) {
      const res = await listFollowUps(box, account, page);
      const who = await waitingOn(account, res.threads.map((t) => t.id));
      const threads = res.threads.map((t) => (t.reminder && who[t.id] ? { ...t, reminder: { ...t.reminder, waitingOn: who[t.id] } } : t));
      return Response.json({ threads, next: res.next, followUps: res.count, status: await readStatusByThread(threads.map((t) => t.id)) });
    }

    // Opening the Inbox also runs this owner's due reminders, so one that just came due is here now.
    const firstInbox = folder === "inbox" && !search && !page;
    if (firstInbox) await runDueSoon(owner).catch((e) => log.error("reminders", e));
    // …and sends this owner's scheduled emails whose time has come (the per-minute task does it too).
    if (firstInbox) await sendDueSoon(owner).catch((e) => log.error("send later", e));
    // What happened in Gmail or on the phone since last time goes into the action log (lib/learning.ts).
    if (firstInbox) after(() => syncSoon(owner, account, box));
    // With Gmail push on, an inbox without a watch yet (newly linked) gets one now (lib/push.ts).
    if (firstInbox) after(() => watchSoon(account));
    const res = await box.list(folder, search, page, { everywhere });
    let threads: ThreadSummary[] = res.threads;
    if (firstInbox) {
      // A conversation that came back sits at the top by the time it came back,
      // even when its last message is older than the rest of the first page.
      const back = await recentlyReturned(account);
      const missing = back.filter((b) => !threads.some((t) => t.id === b.threadId)).map((b) => b.threadId);
      if (missing.length) threads = [...(await box.summaries(missing)).filter((t) => t.inInbox), ...threads];
    }
    // Drafts an agent wrote carry its name (the review queue item behind them).
    const drafts = threads.flatMap((t) => (t.draftId ? [t.draftId] : []));
    if (drafts.length) {
      const items = await itemsForDrafts(owner, account, drafts).catch(() => ({}) as Awaited<ReturnType<typeof itemsForDrafts>>);
      threads = threads.map((t) => (t.draftId && items[t.draftId] ? { ...t, agent: { reviewId: items[t.draftId].id, name: items[t.draftId].agent, kind: items[t.draftId].kind } } : t));      // …and ones set to send later say when.
      const later = await scheduledForDrafts(owner, account, drafts).catch(() => ({}) as Awaited<ReturnType<typeof scheduledForDrafts>>);
      threads = threads.map((t) => (t.draftId && later[t.draftId] ? { ...t, scheduled: later[t.draftId] } : t));
    }
    const rem = await remindersFor(account, threads.map((t) => t.id));
    // A reply to a conversation in Follow up lands here: it leaves that folder.
    const answered = threads.filter((t) => t.inInbox && !t.lastFromMe && rem[t.id]?.status === "returned" && rem[t.id]?.returnedTo === "followup").map((t) => t.id);
    if (answered.length) await leaveFollowUp(box, account, answered, "Answered");
    threads = threads.map((t) => {
      const r = rem[t.id];
      if (!r) return t;
      const cameBack = r.status === "returned" && r.returnedAt && t.inInbox && r.returnedAt > t.date;
      return { ...t, reminder: r, date: cameBack ? r.returnedAt! : t.date };
    });
    const status = await readStatusByThread(threads.map((t) => t.id));
    // The Inbox also tells the folder panel how many follow-ups are waiting (no extra request).
    const followUps = firstInbox ? await followUpCount(account).catch(() => undefined) : undefined;
    // …and how many emails wait in Scheduled.
    const scheduled = firstInbox ? await scheduledCount(owner, account).catch(() => undefined) : undefined;
    return Response.json({ ...res, threads, status, followUps, scheduled });
  } catch (e) {
    return apiError(e);
  }
}
