import "server-only";
import { mimeFor, planSeparateSend } from "./compose.ts";
import { appUrl } from "./google.ts";
import { recordSend } from "./store.ts";
import { hasSignature } from "./signature.ts";
import { hasSentWith } from "./sentwith.ts";
import type { MailProvider } from "./mail.ts";
import { info, leaveFollowUp, reminderAfterSend } from "./reminders.ts";
import { loadFiles } from "./outfiles.ts";
import { deleteUploads } from "./uploads.ts";
import { logActions } from "./learning.ts";
import { DEFAULT_MAIL_SETTINGS, marksDoneOnSend } from "./inboxrules.ts";
import { getMailSettings } from "./mailsettings.ts";
import type { OutgoingMail, ReminderInfo } from "./types.ts";
import { log } from "./log.ts";
import { audit, ownerActor } from "./auditlog.ts";
import type { Actor } from "./audit.ts";
import { recordDraftSent } from "./draftreceipts.ts";

export type SendOutcome = {
  id: string;
  threadId: string;
  tracked: boolean;
  delivered: string[];
  failed: { rcpt: string; error: string }[];
  extraSentCopies: number;
  reminder?: ReminderInfo | null; // the follow-up reminder set on this conversation, if any
  markedDone?: boolean; // send and mark done took the conversation out of the Inbox (Undo: "undone")
};

// Who sent it, for the audit log (lib/audit.ts): the owner from the composer or Agent drafts, or an
// agent's token sending a request the owner approved in conversation.
// "scheduled": Send later's task sending what the owner scheduled (lib/scheduledsends.ts).
export type SentBy = { actor: Actor; via: "composer" | "page" | "chat" | "scheduled"; review?: string };

// The one way mail leaves Sterling Mail: the composer's Send and an approved agent request both
// come through here. Tracked mail goes out as a separate send (clean Sent copy, one tracked copy per
// recipient); untracked mail is a single ordinary send. Every send, and every send that fails, is one
// audit event: who, which inbox, how many recipients, never who they are or what it said.
export async function performSend(box: MailProvider, sending: OutgoingMail, owner?: string, by: SentBy = { actor: ownerActor(), via: "composer" }): Promise<SendOutcome> {
  const recipients = sending.to.length + sending.cc.length + sending.bcc.length;
  // The owner's settings (Settings → Inbox): the "Sent with" line now, send and mark done after.
  const settings = owner ? await getMailSettings(owner).catch(() => DEFAULT_MAIL_SETTINGS) : DEFAULT_MAIL_SETTINGS;
  let out: SendOutcome;
  try {
    out = await deliver(box, sending, owner, settings.sentWith);
  } catch (e) {
    if (owner) await audit({ owner, actor: by.actor, action: "send_failed", inbox: await box.me().then((m) => m.email, () => null), target: by.review ?? sending.threadId ?? null, details: { recipients, via: by.via } });
    throw e;
  }
  if (owner) {
    const inbox = await box.me().then((m) => m.email, () => null);
    await audit({ owner, actor: by.actor, action: "send", inbox, target: out.threadId || null, details: { recipients, delivered: out.delivered.length, failed: out.failed.length, tracked: out.tracked, via: by.via, files: sending.attachments?.length ?? 0 } });
  }
  // Remind me / auto reminders (docs/SPEC.md "Reminders"), once something was delivered.
  if (owner && out.delivered.length) {
    const account = (await box.me()).email;
    await recordDraftSent(owner, account.toLowerCase(), sending.aiDraftRunId, sending.draftId);
    // A follow-up sent on a conversation in the Follow up folder: it leaves the folder (first, so the
    // label comes off; a new reminder, when one is set below, waits again).
    if (out.threadId) await leaveFollowUp(box, account, [out.threadId], "Followed up");
    const r = await reminderAfterSend(owner, account, sending, out.threadId);
    out.reminder = r ? info(r) : null;
  }
  // The action log (lib/learning.ts): what was answered, and whom.
  if (owner && out.delivered.length && out.threadId) {
    await logActions(owner, box, [out.threadId], "sent", "app", "", new Map([[out.threadId, (sending.to[0]?.email || out.delivered[0] || "").toLowerCase()]]));
  }
  // Send and mark done (on by default): a reply takes the conversation out of the Inbox; an
  // answer, or the reminder just set, brings it back. A failure here never fails the send.
  if (marksDoneOnSend(settings, { threadId: sending.threadId && out.threadId, delivered: out.delivered.length }, sending.markDone)) {
    try {
      await box.act([out.threadId], "done");
      out.markedDone = true;
      if (owner) await logActions(owner, box, [out.threadId], "done", "app");
    } catch (e) {
      log.error("send and mark done", e);
    }
  }
  return out;
}

async function deliver(box: MailProvider, sending: OutgoingMail, owner: string | undefined, sentWith: boolean): Promise<SendOutcome> {
  const me = await box.me();
  // The files' bytes first: a draft being sent still holds its own, and sending removes the draft.
  const loaded = await loadFiles(box, owner, sending);
  const { files } = loaded;
  // The inbox's signature goes on unless the writer turned it off or the body already has one
  // (a draft started elsewhere). A failed lookup sends without it rather than not at all.
  const signatureHtml = sending.withSignature !== false && !hasSignature(sending.html) ? (await box.signature().catch(() => ({ html: "" }))).html : "";
  // "Sent with Angel Mail" (lib/sentwith.ts) under it, unless the owner turned it off or it's already there.
  const mail: OutgoingMail = { ...loaded.mail, signatureHtml, sentWith: sentWith && !hasSentWith(sending.html) };
  // Uploaded files are only needed until the email is out.
  const done = () => (owner ? deleteUploads(owner, loaded.uploads) : Promise.resolve());
  if (!mail.track) {
    const sent = await box.send(mimeFor(me, mail, { files }), mail.threadId, mail.draftId);
    await done();
    return { id: sent.id, threadId: sent.threadId, tracked: false, delivered: [...mail.to, ...mail.cc, ...mail.bcc].map((p) => p.email), failed: [], extraSentCopies: 0 };
  }
  const plan = planSeparateSend(me, mail, appUrl(), { files });
  const res = await box.sendSeparately(
    { clean: plan.clean, messageId: plan.messageId, copies: plan.copies.map(({ rcpt, mime }) => ({ rcpt, mime })) },
    mail.threadId,
    mail.draftId,
  );
  await recordSend({
    gmailMessageId: res.id,
    gmailThreadId: res.threadId,
    subject: mail.subject,
    snippetIds: mail.snippetIds,
    links: plan.links,
    account: me.email,
    copies: plan.copies.filter((c) => c.trackedId && res.delivered.includes(c.rcpt)).map((c) => ({ trackedId: c.trackedId!, recipient: c.person })),
  });
  // Kept when nobody got it, so Send can be tried again with the same files.
  if (res.delivered.length) await done();
  return { id: res.id, threadId: res.threadId, tracked: true, delivered: res.delivered, failed: res.failed, extraSentCopies: res.extraSentCopies };
}
