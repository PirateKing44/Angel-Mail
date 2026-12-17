// What keeps a conversation in the Inbox (docs/SPEC.md "Send and mark done"). It sits there because
// someone else wrote, or because a reminder brought it back; the owner's own mail never puts it there.
// Pure: shared by the send path, the cleanup route and the client.

import { cleanUndoSeconds, DEFAULT_UNDO_SEND } from "./undosend.ts";

export type MailSettings = {
  sendMarksDone: boolean; // "Send and mark done": a reply takes the conversation out of the Inbox
  sentWith: boolean; // "Sent with Angel Mail" under every email sent (lib/sentwith.ts), on unless turned off
  undoSendSeconds: number; // Undo send (lib/undosend.ts): how long an email waits after Send; 0 = at once
};

export const DEFAULT_MAIL_SETTINGS: MailSettings = { sendMarksDone: true, sentWith: true, undoSendSeconds: DEFAULT_UNDO_SEND };

export function cleanMailSettings(v: unknown): MailSettings {
  const s = (v || {}) as Partial<MailSettings>;
  const flag = (k: "sendMarksDone" | "sentWith") => (typeof s[k] === "boolean" ? (s[k] as boolean) : DEFAULT_MAIL_SETTINGS[k]);
  return { sendMarksDone: flag("sendMarksDone"), sentWith: flag("sentWith"), undoSendSeconds: cleanUndoSeconds(s.undoSendSeconds) };
}

// After a send: mark the conversation done when it was a reply (sent into a conversation that
// already exists) that reached someone. `asked` is the composer's own choice (⌘⇧Enter is always
// "send and mark done"); without one the setting decides.
export function marksDoneOnSend(s: MailSettings, sent: { threadId?: string; delivered: number }, asked?: boolean): boolean {
  if (!sent.threadId || sent.delivered < 1) return false;
  return asked ?? s.sendMarksDone;
}

// Copies of an email we just sent that Gmail left in the Inbox (an SMTP copy to one of the owner's own
// addresses, or the copy Gmail files itself): these are filed out of the Inbox, never deleted.
export function copiesToFile(copies: { id: string; labelIds?: string[] }[]): string[] {
  return copies.filter((c) => c.labelIds?.includes("INBOX")).map((c) => c.id);
}

// The other copies Gmail kept in Sent next to the clean one (reported as extraSentCopies).
export function extraSentCopies(copies: { id: string; labelIds?: string[] }[], keepId: string): number {
  return copies.filter((c) => c.id !== keepId && c.labelIds?.includes("SENT")).length;
}

export type ClutterMessage = { date: number; fromMe: boolean; reminderNote?: boolean };

// One-time cleanup: true when the conversation sits in the Inbox only because of the owner's own mail,
// i.e. their message is the newest one and nothing brought the conversation back after it (a
// reminder note from another mail app, or one of our reminders that returned it at `returnedAt`).
export function isSentClutter(messages: ClutterMessage[], returnedAt?: number | null): boolean {
  if (!messages.length) return false;
  const byDate = [...messages].sort((a, b) => a.date - b.date);
  if (byDate[byDate.length - 1].reminderNote) return false;
  const real = byDate.filter((m) => !m.reminderNote);
  const last = real[real.length - 1];
  if (!last?.fromMe) return false;
  if (returnedAt && returnedAt >= last.date) return false;
  return true;
}

// Inbox conversations that hold a sent message: the cleanup's candidates. Gmail search matches
// message by message ("in:inbox in:sent" finds nothing when the owner's reply is the only Sent one), so
// the two id lists are intersected instead.
export function inboxWithSent(inboxIds: string[], sentIds: string[]): string[] {
  const sent = new Set(sentIds);
  return [...new Set(inboxIds)].filter((id) => sent.has(id));
}
