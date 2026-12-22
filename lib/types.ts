// Shared between server and browser. Only type imports, so the client bundle stays clean.
import type { OutgoingFile } from "./attachments.ts";
export type { FileSource, OutgoingFile } from "./attachments.ts";

export type Folder = "inbox" | "followup" | "important" | "starred" | "drafts" | "sent" | "done" | "reminders" | "scheduled" | "unsubscribed" | "spam" | "trash" | "all";

// `group` folds a folder under a dropdown in the computer's folder panel: "inbox" under the Inbox row,
// "more" under More. The phone's drawer lists them all.
export const FOLDERS: { id: Folder; label: string; key: string; group?: "inbox" | "more" }[] = [
  { id: "inbox", label: "Inbox", key: "i" },
  { id: "followup", label: "Follow up", key: "f", group: "inbox" }, // returned "if no reply" reminders (Gmail label "Follow up")
  { id: "important", label: "Important", key: "", group: "inbox" },
  { id: "starred", label: "Starred", key: "s", group: "inbox" },
  { id: "drafts", label: "Drafts", key: "d" },
  { id: "sent", label: "Sent", key: "t" },
  { id: "done", label: "Done", key: "e" },
  { id: "reminders", label: "Reminders", key: "h" },
  { id: "scheduled", label: "Scheduled", key: "" }, // Send later (lib/sendlater.ts): listed from scheduled_sends
  { id: "unsubscribed", label: "Unsubscribed", key: "u", group: "more" },
  { id: "spam", label: "Spam", key: "!", group: "more" },
  { id: "trash", label: "Trash", key: "#", group: "more" },
  { id: "all", label: "All Mail", key: "a", group: "more" },
];

export type Person = { name: string; email: string };

export type ThreadSummary = {
  id: string;
  subject: string;
  snippet: string;
  participants: Person[];
  date: number; // ms of the newest message
  unread: boolean;
  starred: boolean;
  inInbox: boolean;
  spam?: boolean; // in Spam and not (also) in the Inbox: ⌘K and ⌘⇧1 then take it out (UI.23)
  messageCount: number;
  hasAttachment: boolean;
  draftId?: string; // set in the Drafts folder
  lastFromMe: boolean;
  label?: string; // auto label chip: marketing, social, forums, news (lib/labels.ts)
  unsubscribable?: boolean; // someone else's message carries List-Unsubscribe (phone: swipe right)
  reminder?: ReminderInfo; // waiting, or returned to the Inbox (then `date` is when it came back)
  agent?: AgentTag; // Drafts: this draft is an item in the agent review queue
  scheduled?: ScheduledTag; // Scheduled and Drafts: this email is set to send later (lib/sendlater.ts)
};

// A scheduled email (Send later, lib/sendlater.ts ScheduledInfo), for the row's "Sends …" chip.
export type ScheduledTag = { id: string; at: number; status: "waiting" | "sending" | "sent" | "failed" | "cancelled"; error?: string };

// The agent behind a draft in the review queue (lib/queue.ts), for the chip on its row.
export type AgentTag = { reviewId: string; name: string; kind: "draft" | "send_request" };

// A follow-up reminder on a conversation (docs/SPEC.md "Reminders"). `at` null = someday.
export type ReminderInfo = {
  id: string;
  status: "pending" | "returned" | "replied" | "cancelled";
  at: number | null;
  condition: "no_reply" | "always";
  auto: boolean;
  since: number;
  returnedAt: number | null;
  returnedTo?: "inbox" | "followup"; // where it came back to (the Inbox, or the Follow up folder)
  waitingOn?: Person[]; // Follow up rows: who it was sent to
  sentAt?: number; // Follow up rows: when the owner's email went out (the row's date is when it came back)
};

export type Message = {
  id: string;
  threadId: string;
  from: Person;
  to: Person[];
  cc: Person[];
  // Bcc is present only on messages whose mailbox has the header, such as sent mail.
  // Reply-To is kept separately from From because it can name a different address.
  bcc?: Person[];
  replyTo?: Person[];
  subject: string;
  date: number;
  html: string; // tracking pixels already stripped
  text: string;
  snippet: string;
  fromMe: boolean;
  messageIdHeader: string;
  references: string;
  attachments: Attachment[];
  invite?: Invite; // set when the email carries a calendar invitation (text/calendar part)
  reminderNote?: boolean; // another mail app's own "This is a reminder" message (lib/remind.ts isReminderNote): never replied to
};

// A file on a message. `partId` names it within the message and is what the download route uses
// (Gmail hands out a new attachmentId each time a message is read; the part stays put).
export type Attachment = {
  messageId: string;
  partId: string;
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string; // /api/attachments/… for this inbox (lib/attachments.ts attachmentUrl)
};

export type InviteResponse = "accepted" | "tentative" | "declined" | "needsAction";

export type Invite = {
  uid: string; // iCalUID, used to find the event on the inbox's Google Calendar
  method: string; // REQUEST, CANCEL, REPLY…
  status: "CONFIRMED" | "TENTATIVE" | "CANCELLED";
  summary: string;
  start: number;
  end: number;
  allDay: boolean;
  timezone: string;
  location: string;
  description: string;
  conferenceUrl: string;
  organizer: Person | null;
  attendees: (Person & { status: InviteResponse; self: boolean })[];
  myStatus: InviteResponse | null; // as of when the email was sent
};

export type Thread = {
  id: string;
  subject: string;
  messages: Message[];
  starred: boolean;
  inInbox: boolean;
  unread: boolean;
  label?: string;
  unsubscribable?: boolean; // someone else's message carries List-Unsubscribe
};

export type ThreadAction = "done" | "undone" | "star" | "unstar" | "read" | "unread" | "trash" | "untrash" | "spam" | "unspam" | "unsubscribe" | "resubscribe" | "followup" | "unfollowup";

// One unsubscribe request (⌘D). "agent" means the sender's page needs a button pressed: Sterling's
// headless browser presses it ("auto"), and anything it can't finish stays for an agent (MCP queue)
// or the owner.
export type Unsubscribe = {
  id: string;
  account: string;
  threadId: string;
  sender: Person;
  subject: string;
  status: "working" | "done" | "agent" | "failed" | "none" | "cancelled";
  method: "" | "one_click" | "email" | "link" | "auto" | "agent" | "manual";
  url: string; // the sender's page, kept so "Open page" works while it waits or after it failed
  detail: string;
  createdAt: number;
  updatedAt: number;
};

export type ClickEvent = { clickedAt: number; url: string; device: "desktop" | "mobile" | "tablet" | "unknown"; client: string; who: string };

export type OpenEvent = { openedAt: number; device: "desktop" | "mobile" | "tablet" | "unknown"; client: string; who: string; ua?: string };

// Read status for one sent message, keyed by Gmail message id in API responses.
export type ReadStatus = {
  trackedId: string;
  sentAt: number;
  recipients: Person[];
  opens: OpenEvent[];
  clicks: ClickEvent[];
  // One entry per recipient copy, so the card can say who has not opened yet.
  copies: { trackedId: string; recipient: Person; opens: number; clicks: number }[];
};

export type Snippet = {
  id: string;
  name: string;
  subject: string;
  bodyHtml: string;
  sends: number;
  opened: number; // sends with at least one open
  updatedAt: number;
};

export type OutgoingMail = {
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string; // the new text only
  quoteHtml?: string; // quoted thread or forwarded message, kept after the tracker
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  snippetIds: string[];
  draftId?: string;
  // Opaque successful Draft for me run. It joins that write to the Gmail draft and send receipt.
  aiDraftRunId?: string;
  track: boolean;
  withSignature?: boolean; // false leaves the inbox's signature off (default: on)
  signatureHtml?: string; // filled in by performSend from the inbox, never taken from the request
  sentWith?: boolean; // the "Sent with Angel Mail" line (lib/sentwith.ts); set by performSend from the owner's setting, never taken from the request
  // "Remind me" from the composer: a time (null = someday) or off. Unset: the auto reminder rule.
  remind?: { at: number | null; condition: "no_reply" | "always" } | { off: true };
  tz?: string; // the writer's time zone, for the default reminder time
  attachments?: OutgoingFile[]; // files, and pictures in the text (inline); bytes are read at send time
  markDone?: boolean; // ⌘⇧Enter: send and mark done whatever the setting says (lib/inboxrules.ts)
};
