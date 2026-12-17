import "server-only";
import { isDemo } from "./auth.ts";
import type { InboxSignature } from "./signature.ts";
import type { HistoryRecord, StudyPage } from "./habits.ts";
import type { TextSample } from "./identity.ts";
import type { ClutterMessage } from "./inboxrules.ts";
import type { Folder, OutgoingFile, Person, Thread, ThreadAction, ThreadSummary } from "./types.ts";
import type { CleanupRow, MailFilter } from "./forever.ts";

// A saved draft as the composer opens it. Its files point at the draft's own message in Gmail, and
// pictures in its text show through the download route (lib/attachments.ts cidToComposer).
export type DraftData = { to: Person[]; cc: Person[]; bcc: Person[]; subject: string; html: string; threadId: string; inReplyTo: string; references: string; attachments: OutgoingFile[] };

// One separate send: `clean` is filed in Sent (no tracker), and each copy goes to
// exactly one recipient. All carry the same Message-ID.
export type SeparateSend = { clean: string; messageId: string; copies: { rcpt: string; mime: string }[] };
export type SeparateResult = {
  id: string;
  threadId: string;
  delivered: string[];
  failed: { rcpt: string; error: string }[];
  extraSentCopies: number; // copies Gmail filed itself; reported, filed out of the Inbox, never deleted
};

// An Inbox conversation that holds something the owner sent: who wrote when (the cleanup decides with
// lib/inboxrules.ts isSentClutter).
export type SentInInbox = { id: string; subject: string; messages: ClutterMessage[] };
// One slice of the cleanup's reading: `next` is where to carry on (null: all read), out of `total`.
export type SentInInboxPage = { threads: SentInInbox[]; next: number | null; total: number };

export type ListResult = { threads: ThreadSummary[]; next?: string };

// Just enough of a conversation for reminders: who wrote when, and whether it's in the Inbox.
export type ThreadMeta = {
  subject: string;
  inInbox: boolean;
  messages: { date: number; fromMe: boolean; from: Person; to: Person[]; cc: Person[] }[];
};

// The newest message in a thread from someone else, with what unsubscribe needs.
export type UnsubSource = {
  from: Person;
  subject: string;
  listUnsubscribe: string;
  listUnsubscribePost: string;
  listId: string;
  html: string;
  queued: boolean; // the thread still carries the Unsubscribed label (false once Undo moved it back)
};

// One attachment's bytes, with the name and type taken from the message itself (never the request).
export type AttachmentFile = { filename: string; mimeType: string; data: Uint8Array };

export interface MailProvider {
  me(): Promise<Person>;
  // `everywhere`: a search also looks in Spam and Trash (lib/searchscope.ts, folder "all").
  list(folder: Folder, search?: string, pageToken?: string, opts?: { everywhere?: boolean }): Promise<ListResult>;
  thread(id: string): Promise<Thread>;
  act(ids: string[], action: ThreadAction): Promise<void>;
  label(ids: string[], name: string, on: boolean): Promise<void>; // a user label by name, made if missing (agent proposals)
  send(mime: string, threadId?: string, draftId?: string): Promise<{ id: string; threadId: string }>;
  sendSeparately(s: SeparateSend, threadId?: string, draftId?: string): Promise<SeparateResult>;
  saveDraft(mime: string, threadId?: string, draftId?: string): Promise<{ draftId: string; messageId: string; threadId?: string }>;
  getDraft(draftId: string): Promise<DraftData>;
  deleteDraft(draftId: string): Promise<void>;
  unsubscribeSource(threadId: string): Promise<UnsubSource | null>;
  signature(): Promise<InboxSignature>; // what Send adds for this inbox ("" html: none)
  threadMeta(id: string): Promise<ThreadMeta | null>; // null: the conversation is gone
  summaries(ids: string[]): Promise<ThreadSummary[]>; // list rows for these conversations (missing ones left out)
  attachment(messageId: string, partId: string): Promise<AttachmentFile | null>; // null: no such file
  studyPage(days: number, pageToken?: string): Promise<StudyPage>; // the mailbox study (lib/learning.ts): who wrote when, metadata only
  historyId(): Promise<string>; // the mailbox's mark for "now", to read later changes from
  history(since: string): Promise<{ records: HistoryRecord[]; historyId: string } | null>; // changes since the mark; null: the mark is too old
  textSample(kind: "sent" | "others", days: number, max: number, to?: string): Promise<TextSample[]>; // the profile's material (lib/identity.ts): own sent mail (to one address when `to` is given), or personal mail from others
  // The same samples for given message ids (the examples lib/similar.ts found), own words only.
  // Optional: a provider without it gets the examples Draft for me always picked.
  textsById?(ids: string[]): Promise<TextSample[]>;
  userLabels(): Promise<string[]>; // the owner's own label names
  sentInInbox(from?: number, budgetMs?: number): Promise<SentInInboxPage>; // Inbox conversations holding a sent message (the one-time cleanup), read in resumable slices
  // Deleting forever (lib/forever.ts: Shred, Delete forever, Free up space, retention rules). Nothing
  // goes through Trash. Only lib/forever-server.ts calls these, and only for the owner's own session
  // or the owner's own retention rules; agents never reach them.
  scanForCleanup(filter: MailFilter, max: number): Promise<{ rows: CleanupRow[]; count: number; more: boolean }>; // conversations a filter finds, with their size
  deleteThreadsForever(ids: string[]): Promise<{ threads: string[]; messages: string[] }>; // whole conversations; the message ids they held
  deleteMatchingForever(filter: MailFilter, max: number, budgetMs: number): Promise<{ deleted: number; more: boolean }>; // messages a filter finds, in slices
}

export async function mailbox(): Promise<MailProvider> {
  if (isDemo()) {
    const { DemoProvider } = await import("./demo.ts");
    return slowedDown(new DemoProvider());
  }
  const { activeAccount } = await import("./accounts.ts");
  const { requireAccess, requireEmail } = await import("./auth.ts");
  await requireAccess(await requireEmail());
  const email = await activeAccount();
  const { GmailProvider } = await import("./gmail.ts");
  return new GmailProvider(email);
}

// A provider for a specific inbox, after checking it belongs to `owner` (the MCP endpoint, the
// approval page and everything that runs without the owner there). There is no way to open an inbox
// without naming the owner it is opened for.
export async function mailboxFor(owner: string, account?: string): Promise<MailProvider> {
  if (isDemo()) {
    const { DemoProvider } = await import("./demo.ts");
    return new DemoProvider();
  }
  const { listAccounts } = await import("./accounts.ts");
  const { HttpError, ownerAllowed, requireAccess } = await import("./auth.ts");
  // Someone who was removed is out everywhere, not only in the browser (C18).
  if (!(await ownerAllowed(owner))) throw new HttpError(403, `${owner} may no longer use this server.`);
  await requireAccess(owner);
  const want = (account || owner).toLowerCase();
  const accounts = await listAccounts(owner);
  if (!accounts.some((a) => a.email === want)) {
    throw new HttpError(403, `${want} is not one of your linked inboxes (${accounts.map((a) => a.email).join(", ")})`);
  }
  const { GmailProvider } = await import("./gmail.ts");
  return new GmailProvider(want);
}

// DEMO_LATENCY_MS=1500 makes the demo mailbox answer as slowly as Gmail on a bad day, to see what a
// tap looks like while it waits (the busy envelope, optimistic rows). Demo only.
function slowedDown(box: MailProvider): MailProvider {
  const ms = Number(process.env.DEMO_LATENCY_MS || 0);
  if (!ms) return box;
  return new Proxy(box, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof v !== "function") return v;
      return async (...args: unknown[]) => {
        await new Promise((r) => setTimeout(r, ms));
        return v.apply(target, args);
      };
    },
  });
}
