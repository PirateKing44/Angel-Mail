import "server-only";
import { draftBodyHtml } from "./draft-html.ts";
import { decodeWords, parseMime as parseRaw, parsePeople, type MimeFile } from "./mime.ts";
import { stripPixels } from "./tracking.ts";
import { parseInvite } from "./ics.ts";
import { autoLabel } from "./labels.ts";
import { getSavedSignature } from "./store.ts";
import { DEFAULT_REMINDER_SETTINGS, defaultRemindAt } from "./remind.ts";
import type { InboxSignature } from "./signature.ts";
import { attachmentUrl, cidToComposer } from "./attachments.ts";
import { HttpError } from "./auth.ts";
import type { Attachment, Folder, Message, OutgoingFile, Person, Thread, ThreadAction, ThreadSummary } from "./types.ts";
import type { AttachmentFile, ListResult, MailProvider, SentInInbox, SentInInboxPage, SeparateResult, SeparateSend, ThreadMeta, UnsubSource } from "./mail.ts";
import type { HistoryRecord, StudyPage } from "./habits.ts";
import { ownWords, type TextSample } from "./identity.ts";
import { DEMO_PERSONA } from "./persona.ts";
import { matchesFilter, type CleanupRow, type FilterMsg, type MailFilter } from "./forever.ts";

// An in-memory mailbox with fictional people, for building Angel Mail: a development server with
// DEMO_MODE=1 (lib/config.ts isDemoEnv), never a deployed copy. It behaves like Gmail labels so every shortcut can be exercised without an account.
// Its owner is the neutral persona in lib/persona.ts; everyone else is on .example domains.

const ME: Person = { name: DEMO_PERSONA.name, email: DEMO_PERSONA.email };
const FIRST = DEMO_PERSONA.first;

type DemoMsg = Message & { labels: Set<string>; unsub?: { header: string; post: string }; bytes?: number };
type DemoThread = { id: string; messages: DemoMsg[]; draftId?: string };
type Store = { threads: DemoThread[]; seq: number };

const now = Date.now();
const H = 3600_000;

function msg(threadId: string, i: number, from: Person, subject: string, body: string, ago: number, labels: string[]): DemoMsg {
  const fromMe = from.email === ME.email;
  return {
    id: `${threadId}-m${i}`,
    threadId,
    from,
    to: fromMe ? [{ name: "Jordan Lee", email: "jordan@example.com" }] : [ME],
    cc: [],
    subject,
    date: now - ago,
    html: body
      .split("\n\n")
      .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
      .join(""),
    text: body,
    snippet: body.replace(/\s+/g, " ").slice(0, 140),
    fromMe,
    messageIdHeader: `<${threadId}-m${i}@demo.example>`,
    references: "",
    attachments: demoAttachments(`${threadId}-m${i}`),
    labels: new Set(fromMe ? ["SENT", ...labels.filter((l) => l !== "UNREAD")] : labels),
  };
}

// A Google Calendar invitation with Zoom, so the invite card and RSVP can be tried in demo mode.
function inviteMsg(): DemoMsg {
  const d = new Date(now + 2 * 24 * H);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const ics = [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `DTSTART;TZID=America/New_York:${ymd}T113000`,
    `DTEND;TZID=America/New_York:${ymd}T120000`,
    "ORGANIZER;CN=Priya Shah:mailto:priya@northwind.example",
    "UID:demo-invite-1@google.com",
    `ATTENDEE;PARTSTAT=NEEDS-ACTION;CN=${ME.name}:mailto:${ME.email}`,
    "ATTENDEE;PARTSTAT=ACCEPTED;CN=Priya Shah:mailto:priya@northwind.example",
    "ATTENDEE;PARTSTAT=TENTATIVE;CN=Marcus Webb:mailto:marcus@harborgroup.example",
    "DESCRIPTION:Walk through the three priorities before the board meeting.\\n\\nPriya Shah is inviting you to a scheduled Zoom meeting.\\n\\nJoin Zoom Meeting\\nhttps://zoom.us/j/99900011122?pwd=demo\\n\\nMeeting ID: 999 0001 1122\\nPasscode: 123456\\n\\n---\\n\\nOne tap mobile\\n+13017158592\\,\\,99900011122# US (Washington DC)\\n\\n---\\n\\nDial by your location\\n• +1 301 715 8592 US (Washington DC)\\n• +1 305 224 1968 US",
    "LOCATION:https://zoom.us/j/99900011122?pwd=demo",
    "SUMMARY:Q4 planning call",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const m = msg("t12", 0, { name: "Priya Shah", email: "priya@northwind.example" }, `Invitation: Q4 planning call @ ${d.toDateString()} 11:30am - 12pm (EDT)`, "You have been invited to Q4 planning call.\n\nJoin Zoom Meeting: https://zoom.us/j/99900011122?pwd=demo\n\nInvitation from Google Calendar", 0.2 * H, ["INBOX", "UNREAD", "IMPORTANT"]);
  m.invite = parseInvite(ics, ME.email) || undefined;
  return m;
}

// A client proposing a follow-up in person ("next Wednesday at 1:00 pm", office address in the
// signature), copied to two colleagues: what Create a Meeting (B) pre-fills from.
function meetingAsk(): DemoMsg {
  const sam = { name: "Sam Carter", email: "sam@harborbuild.example" };
  const body = [
    `${FIRST}:`,
    "Thanks very much for your time today.",
    "Let's plan to meet back at the office next Wednesday at 1:00 pm to go over your findings and recommendations.",
    "Sam Carter, VP – Project Development\nHarbor Build & Remodel, Inc.\n410 King Street  Charleston, SC  29403\nc: 843.555.0142",
  ].join("\n\n");
  const m = msg("t40", 0, sam, "Thank you", body, 0.1 * H, ["INBOX", "UNREAD", "IMPORTANT"]);
  m.to = [ME, { name: "Rob Hale", email: "rob@harborbuild.example" }];
  m.cc = [{ name: "Pat Moore", email: "pat@harborbuild.example" }];
  return m;
}

// ---------- Demo attachments ----------
// Small real files, so preview and download can be tried without a Google account.

// A one-page PDF with a line of text. Offsets in the xref table are counted, so viewers open it.
function demoPdf(title: string, lines: string[]): Uint8Array {
  const esc = (t: string) => t.replace(/[\\()]/g, (c) => "\\" + c);
  const text = [`BT /F1 20 Tf 72 720 Td (${esc(title)}) Tj ET`, ...lines.map((l, i) => `BT /F1 12 Tf 72 ${686 - i * 18} Td (${esc(l)}) Tj ET`)].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const DEMO_PNG = "iVBORw0KGgoAAAANSUhEUgAAAPAAAACWCAIAAABvmpKCAAACNklEQVR42u3dsW0DMRQFQfajWtS8K3DkFhQYBhwaSh3ckfsH2Ar4Jjwe18/3S8q0HIGAloCWgJaAFtAS0BLQEtAS0AJaAloCWgJaAlpAS0BLQEtAS0ALaAloCWgJaAloAa33I3s+rsyBA30kXNCBHsQXcaD7gvmeDjqPGO4FMdxAc0w20ByTDTTHZM8CTSHWBdDYkR0BzRnWEdBsYR0BzRPWEdAMYR0BzQ3WEdCsYN0BjQjTEdBkYN0BDQTTEdAcYN0BbX6mO6ANz3QEtL2x7oA2M9Md0AZmugPatEx3QBuV6Q5oc+oa00ALaJq1q+lFs0qmF80qmQZaQNOsXU0vmlUyDbSAplm7mgZaQAOtOaCNpBtNAy2ggdYQ0ObRvaaBFtBAC2gJaAENtIAGWkADLaAloAU00AIaaAENtLKgmZbPRwU00ALanUK5Uwi0gDaVSqCZ1i2agRbQTGtXzf4PrZRmoAU009pVs1ewlNLsnUKlNAMtoJnWrpovBc00zTXQTNNcA800zTXQTNNcA401ykHQTNNcA800zTXQWKMcBM00zTXQWKMcBM00zTXQWKMcBI01yv8B8/X5sX8MbdIBVI4AjTXKQdBYoxwEjTXKQdBkc9wEjTXKQdBkD3ecBU32TMd90GSPcjwINNx5xHNBj8I9dNaxoHu+jQj0wcQNBPSR0B040AJaAloCWgJaAlpAS0BLQEtAS0ALaAloCWgJaAloAS0BLQEtAS0BLaAloCWgJaClv34BMImh7AkiBrEAAAAASUVORK5CYII=";

type DemoFile = { filename: string; mimeType: string; data: () => Uint8Array };
const DEMO_FILES: Record<string, DemoFile[]> = {
  // Old files (Free up space, roadmap CL.1): the recording's notes; the message's size stands for the video.
  "t53-m0": [{ filename: "Workshop notes.pdf", mimeType: "application/pdf", data: () => demoPdf("Workshop notes", ["Recording: 1 h 42 min.", "Prompts and slides are in the earlier email."]) }],
  "t2-m0": [
    { filename: `${DEMO_PERSONA.company} proposal - operations retainer.pdf`, mimeType: "application/pdf", data: () => demoPdf("Operations retainer", ["Phase 1: audit and quick wins (30 days)", "Phase 2: build the first two automations", "Phase 3: run, measure, improve", "Fixed monthly fee. Cancel any month."]) },
    { filename: "Pricing & phases.csv", mimeType: "text/csv", data: () => new TextEncoder().encode("phase,weeks,fee\nAudit,4,$3000\nBuild,8,$6000\nRun,ongoing,$3000/mo\n") },
  ],
  "t7-m1": [
    { filename: "Services agreement.pdf", mimeType: "application/pdf", data: () => demoPdf("Services agreement", ["Between Clearwater and " + DEMO_PERSONA.company + ".", "Term: 12 months. Fees as in the scope."]) },
    { filename: "Scope of work.pdf", mimeType: "application/pdf", data: () => demoPdf("Scope of work", ["Kick-off, audit, two automations, monthly review."]) },
  ],
  "t7-m0": [
    { filename: "4% addendum.pdf", mimeType: "application/pdf", data: () => demoPdf("Addendum: 4% compensation", [`Signed by Sam Rivera and ${DEMO_PERSONA.name}.`, "Effective on the kick-off date."]) },
    { filename: "Kick-off whiteboard.png", mimeType: "image/png", data: () => Buffer.from(DEMO_PNG, "base64") },
    { filename: "Résumé – Sam Rivera.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: () => new TextEncoder().encode("Demo file: a Word document would download here.") },
  ],
};

function demoAttachments(messageId: string): Attachment[] {
  return (DEMO_FILES[messageId] || []).map((f, i) => {
    const partId = String(i + 1);
    return { messageId, partId, attachmentId: `demo-${messageId}-${partId}`, filename: f.filename, mimeType: f.mimeType, size: f.data().length, url: attachmentUrl("", messageId, partId) };
  });
}

function to(m: DemoMsg, email: string, name: string): DemoMsg {
  m.to = [{ name, email }];
  return m;
}

// A sent message whose reminder has come back: in the Follow up folder (or, from before that
// folder, the Inbox), unread.
function returned(m: DemoMsg, email: string, name: string, where: "FOLLOWUP" | "INBOX" = "FOLLOWUP"): DemoMsg {
  to(m, email, name);
  m.labels.add(where);
  m.labels.add("UNREAD");
  return m;
}

export const DEMO_REMINDERS: { id: string; threadId: string; subject: string; recipients: Person[]; since: number; at: number; status: string; returnedTo?: "inbox" | "followup" }[] = [
  {
    id: "demo-reminder-returned",
    threadId: "t15",
    subject: "Pricing for the Harbor Group pilot",
    recipients: [{ name: "Marcus Webb", email: "marcus@harborgroup.example" }],
    since: now - 52 * H,
    at: now - 0.4 * H,
    status: "returned",
    returnedTo: "followup",
  },
  {
    id: "demo-reminder-followup-2",
    threadId: "t17",
    subject: "Next step on the onboarding audit",
    recipients: [{ name: "Priya Shah", email: "priya@northwind.example" }],
    since: now - 100 * H,
    at: now - 26 * H,
    status: "returned",
    returnedTo: "followup",
  },
  {
    id: "demo-reminder-old-inbox",
    threadId: "t18",
    subject: "Speaker fee and dates",
    recipients: [{ name: "Lena Park", email: "lena@summit.example" }],
    since: now - 150 * H,
    at: now - 98 * H,
    status: "returned",
    returnedTo: "inbox",
  },
  {
    id: "demo-reminder-waiting",
    threadId: "t16",
    subject: "Slides and prompt library",
    recipients: [{ name: "Dana Ortiz", email: "dana@brightpath.example" }],
    since: now - 2 * H,
    at: defaultRemindAt(now - 2 * H, DEFAULT_REMINDER_SETTINGS),
    status: "pending",
  },
];

// A message as big as one with large files (the demo has no real ones that size), for Free up space.
function sized(m: DemoMsg, bytes: number): DemoMsg {
  m.bytes = bytes;
  return m;
}

// Gmail's sizeEstimate for a demo message: its text and files, plus headers.
const bytesOf = (m: DemoMsg) => m.bytes ?? 800 + m.html.length + m.attachments.reduce((n, a) => n + a.size, 0);
// A message as lib/forever.ts matches it. A star on the conversation counts on every message.
const filterMsg = (m: DemoMsg, starred: boolean): FilterMsg => ({
  from: m.from.email,
  subject: m.subject,
  date: m.date,
  labels: starred ? [...m.labels, "STARRED"] : m.labels,
  bytes: bytesOf(m),
  hasAttachment: m.attachments.length > 0,
  fromMe: m.fromMe,
});
const threadStarred = (t: DemoThread) => t.messages.some((m) => m.labels.has("STARRED"));

function withUnsub(m: DemoMsg, header: string, post: string): DemoMsg {
  m.unsub = { header, post };
  return m;
}

function seed(): Store {
  const p = (name: string, email: string): Person => ({ name, email });
  const t = (id: string, msgs: DemoMsg[]): DemoThread => ({ id, messages: msgs });
  const jordan = p("Jordan Lee", "jordan@example.com");
  const avery = p("Avery Chen", "avery@northwind.example");
  const threads: DemoThread[] = [
    t("t40", [meetingAsk()]),
    t("t12", [inviteMsg()]),
    t("t1", [msg("t1", 0, p("Priya Shah", "priya@northwind.example"), "Q4 planning call", `Hi ${FIRST},\n\nCan we move our planning call to Thursday at 2pm ET? I'd like to walk through the three priorities before the board meeting.\n\nThanks,\nPriya`, 0.4 * H, ["INBOX", "UNREAD", "IMPORTANT"])]),
    t("t2", [
      { ...msg("t2", 0, ME, "Proposal: operations retainer", `Hi Jordan,\n\nAttached is the proposal we discussed. Three phases, fixed monthly fee, first results in 30 days.\n\nBest,\n${FIRST}`, 26 * H, ["SENT"]), cc: [avery], bcc: [p("Sam Diaz", "sam@example.com")] },
      { ...msg("t2", 1, jordan, "Re: Proposal: operations retainer", `Thanks ${FIRST}, this looks right. Sharing with our COO today and will come back by Friday.`, 2 * H, ["INBOX", "UNREAD"]), cc: [avery] },
    ]),
    t("t3", [msg("t3", 0, p("Stripe", "receipts@stripe.example"), "Your receipt #2114-9102", "Payment of $500.00 received for Strategy session. Thank you for your business.", 5 * H, ["INBOX"])]),
    t("t4", [msg("t4", 0, p("Marcus Webb", "marcus@harborgroup.example"), `Intro: Marcus <> ${FIRST}`, `${FIRST}, meet Marcus. Marcus runs operations at Harbor Group and is looking at how AI fits into their intake process. I'll let you two take it from here.`, 7 * H, ["INBOX", "UNREAD"])]),
    t("t5", [msg("t5", 0, p("Dana Ortiz", "dana@brightpath.example"), "Workshop follow-up", "Loved the session yesterday. Could you send the slides and the prompt library you mentioned?", 9 * H, ["INBOX"])]),
    t("t6", [withUnsub(msg("t6", 0, p("Product Hunt Daily", "digest@producthunt.example"), "Top launches today", "Five tools worth a look today, including two new agent frameworks and a calendar app.", 11 * H, ["INBOX", "CATEGORY_UPDATES"]), "<https://producthunt.example/unsub/abc>", "List-Unsubscribe=One-Click")]),
    t("t13", [withUnsub(msg("t13", 0, p("Big Box Deals", "deals@bigbox.example"), "48 hours only: 40% off", "Our biggest sale of the season ends Sunday. Unsubscribe: https://bigbox.example/email/unsubscribe?u=7", 13 * H, ["INBOX", "CATEGORY_PROMOTIONS"]), "<https://bigbox.example/email/unsubscribe?u=7>", "")]),
    t("t14", [msg("t14", 0, p("LinkedIn", "messages-noreply@linkedin.example"), "Dana Ortiz sent you a message", "Dana: Great session yesterday. Can we connect next week about the team rollout?", 15 * H, ["INBOX", "UNREAD", "CATEGORY_SOCIAL"])]),
    // Files on two days, for the conversation's Files list (UI.11): the draft five days ago, the signed copy yesterday.
    t("t7", [
      msg("t7", 1, p("Sam Rivera", "sam@clearwater.example"), "Contract signed", `Hi ${FIRST},\n\nHere is the agreement and the scope for your review. Sign when it looks right.\n\nSam`, 116 * H, ["INBOX"]),
      msg("t7", 2, ME, "Re: Contract signed", "Thanks Sam, it looks right. I'll sign it this week.", 100 * H, ["SENT"]),
      msg("t7", 0, p("Sam Rivera", "sam@clearwater.example"), "Re: Contract signed", "Signed copy attached. Looking forward to kicking off on Monday.", 20 * H, ["INBOX", "STARRED"]),
    ]),
    t("t8", [msg("t8", 0, p("Lena Park", "lena@summit.example"), "Podcast invite", `Hi ${FIRST}, we'd love to have you on the Operators podcast next month to talk about AI teams in small companies. Interested?`, 30 * H, ["INBOX", "UNREAD"])]),
    t("t9", [msg("t9", 0, ME, "Following up on our call", `Hi Lena,\n\nIt was great talking today. As promised, here's the one-page summary of the plan.\n\n${FIRST}`, 50 * H, ["SENT"])]),
    t("t10", [msg("t10", 0, p("GitHub", "noreply@github.example"), "[website] CI passed", "All checks passed on main.", 60 * H, [])]),
    t("t11", [msg("t11", 0, p("Win a free cruise", "promo@spammy.example"), "You've been selected!!!", "Click now to claim.", 70 * H, ["SPAM"])]),
    // For Free up space, Delete forever and Shred (roadmap CL.1): Trash, a big email, old promotions
    // and old sign-in codes, all out of the Inbox.
    t("t50", [msg("t50", 0, p("Northwind Weekly", "weekly@northwind.example"), "This week at Northwind", "Office hours moved to Thursday. New hires, a recipe and the parking lot plan.", 9 * 24 * H, ["TRASH", "CATEGORY_UPDATES"])]),
    t("t51", [msg("t51", 0, p("Big Box Deals", "deals@bigbox.example"), "Last chance: free shipping", "Free shipping ends at midnight.", 20 * 24 * H, ["TRASH", "CATEGORY_PROMOTIONS"])]),
    t("t52", [sized(msg("t52", 0, p("Rob Hale", "rob@harborbuild.example"), "Site photos (full size)", `Hi ${FIRST},\n\nAll 64 photos from the walkthrough, full size, as you asked.\n\nRob`, 210 * 24 * H, []), 31 * 1024 * 1024)]),
    t("t53", [sized(msg("t53", 0, p("Dana Ortiz", "dana@brightpath.example"), "Workshop recording", "The recording from the spring workshop, in case your team wants it.", 800 * 24 * H, []), 14 * 1024 * 1024)]),
    t("t54", [msg("t54", 0, p("Big Box Deals", "deals@bigbox.example"), "Spring sale: 30% off everything", "Our spring sale is on. Shop now.", 420 * 24 * H, ["CATEGORY_PROMOTIONS"])]),
    t("t55", [msg("t55", 0, p("Big Box Deals", "deals@bigbox.example"), "New arrivals for the holidays", "Gift ideas for everyone on your list.", 600 * 24 * H, ["CATEGORY_PROMOTIONS"])]),
    t("t56", [msg("t56", 0, p("Clearwater Bank", "no-reply@clearwaterbank.example"), "Your verification code is 482913", "Your verification code is 482913. It expires in 10 minutes. Never share it with anyone.", 12 * 24 * H, ["CATEGORY_UPDATES"])]),
    t("t57", [msg("t57", 0, p("Northwind Portal", "security@northwind.example"), "Sign-in code for the Northwind portal", "Use 771204 to sign in. If this wasn't you, change your password.", 40 * 24 * H, ["CATEGORY_UPDATES"])]),
    // Sent mail with reminders (DEMO_REMINDERS): t15 and t17 came back to Follow up, t18 to the Inbox
    // (before that folder existed), t16 is still waiting.
    t("t15", [returned(msg("t15", 0, ME, "Pricing for the Harbor Group pilot", `Hi Marcus,\n\nHere is the pricing for the 60-day pilot we talked about. Could you let me know by Friday whether you'd like to start in November?\n\nBest,\n${FIRST}`, 52 * H, ["SENT"]), "marcus@harborgroup.example", "Marcus Webb")]),
    t("t17", [returned(msg("t17", 0, ME, "Next step on the onboarding audit", `Hi Priya,\n\nThe audit is done and the summary is attached. Do you want to go ahead with phase two in December?\n\n${FIRST}`, 100 * H, ["SENT"]), "priya@northwind.example", "Priya Shah")]),
    t("t18", [returned(msg("t18", 0, ME, "Speaker fee and dates", `Hi Lena,\n\nHappy to do the podcast. Would the 12th or the 19th work for recording?\n\n${FIRST}`, 150 * H, ["SENT"]), "lena@summit.example", "Lena Park", "INBOX")]),
    t("t16", [to(msg("t16", 0, ME, "Slides and prompt library", `Hi Dana,\n\nHere are the slides and the prompt library from the workshop. Which two prompts would your team like to start with?\n\n${FIRST}`, 2 * H, ["SENT"]), "dana@brightpath.example", "Dana Ortiz")]),
  ];
  return { threads, seq: 100 };
}

function store(): Store {
  const g = globalThis as unknown as { __smDemo?: Store };
  return (g.__smDemo ??= seed());
}

// "Delete my account" in the demo: the mailbox starts over as it was seeded.
export function resetDemo(): void {
  const g = globalThis as unknown as { __smDemo?: Store; __smDemoFiles?: unknown; __smDemoOutbox?: unknown };
  g.__smDemo = undefined;
  g.__smDemoFiles = undefined;
  g.__smDemoOutbox = undefined;
}

function inFolder(t: DemoThread, f: Folder): boolean {
  const l = new Set(t.messages.flatMap((m) => [...m.labels]));
  const live = !l.has("TRASH") && !l.has("SPAM");
  switch (f) {
    case "inbox":
      return l.has("INBOX") && live;
    case "important":
      return l.has("IMPORTANT") && live;
    case "starred":
      return l.has("STARRED") && live;
    case "drafts":
      return !!t.draftId;
    case "sent":
      return l.has("SENT") && live;
    case "done":
      return !l.has("INBOX") && live && !t.draftId;
    case "reminders":
      return false; // listed from the reminders table
    case "scheduled":
      return !!t.draftId; // listed from scheduled_sends; a search looks in Drafts
    case "unsubscribed":
      return l.has("UNSUBSCRIBED") && live;
    case "followup":
      return l.has("FOLLOWUP") && live;
    case "spam":
      return l.has("SPAM");
    case "trash":
      return l.has("TRASH");
    case "all":
      return live;
  }
}

function summarize(t: DemoThread): ThreadSummary {
  const msgs = t.messages;
  const last = msgs[msgs.length - 1];
  const labels = new Set(msgs.flatMap((m) => [...m.labels]));
  const seen = new Map<string, Person>();
  for (const m of msgs) seen.set(m.from.email, m.fromMe ? { name: "me", email: ME.email } : m.from);
  return {
    id: t.id,
    subject: msgs[0].subject,
    snippet: last.snippet,
    participants: [...seen.values()],
    date: last.date,
    unread: labels.has("UNREAD"),
    starred: labels.has("STARRED"),
    inInbox: labels.has("INBOX"),
    spam: (labels.has("SPAM") && !labels.has("INBOX")) || undefined,
    messageCount: msgs.length,
    hasAttachment: msgs.some((m) => m.attachments.length > 0),
    draftId: t.draftId,
    lastFromMe: last.fromMe,
    label: autoLabel(labels, msgs.some((m) => !m.fromMe && !!m.unsub)),
    unsubscribable: msgs.some((m) => !m.fromMe && !!m.unsub),
  };
}

type Parsed = { to: Person[]; cc: Person[]; bcc: Person[]; subject: string; html: string; inReplyTo: string; files: (MimeFile & { inline: boolean })[] };

function parseMime(mime: string): Parsed {
  const p = parseRaw(mime);
  const html = draftBodyHtml(p.html);
  const h = (n: string) => p.headers[n.toLowerCase()] || "";
  return { to: parsePeople(h("To")), cc: parsePeople(h("Cc")), bcc: parsePeople(h("Bcc")), subject: decodeWords(h("Subject")), html, inReplyTo: h("In-Reply-To"), files: p.files };
}

// Files on mail "sent" or saved as drafts in the demo, by message id, served like Gmail's.
function sentFiles(): Map<string, (MimeFile & { inline: boolean })[]> {
  const g = globalThis as unknown as { __smDemoFiles?: Map<string, (MimeFile & { inline: boolean })[]> };
  return (g.__smDemoFiles ??= new Map());
}

// Keeps a message's files and shows its inline pictures through the download route, as Gmail does.
function keepFiles(messageId: string, p: Parsed): { html: string; attachments: Attachment[] } {
  sentFiles().set(messageId, p.files);
  const partOf = (i: number) => String(i + 1);
  const html = cidToComposer(p.html, (cid) => {
    const i = p.files.findIndex((f) => f.cid === cid);
    return i < 0 ? null : attachmentUrl("", messageId, partOf(i));
  }).replace(/\sdata-sm-cid="[^"]*"/g, "");
  const attachments = p.files
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => !(f.cid && p.html.includes(`cid:${f.cid}`)))
    .map(({ f, i }) => ({ messageId, partId: partOf(i), attachmentId: `demo-${messageId}-${partOf(i)}`, filename: f.filename, mimeType: f.mimeType, size: f.data.byteLength, url: attachmentUrl("", messageId, partOf(i)) }));
  return { html, attachments };
}

export class DemoProvider implements MailProvider {
  async me() {
    return ME;
  }

  async signature(): Promise<InboxSignature> {
    const saved = await getSavedSignature(ME.email);
    if (saved !== null) return { html: saved, source: "saved" };
    return { html: `<div dir="ltr"><div>${DEMO_PERSONA.name}</div><div>${DEMO_PERSONA.company}</div><div><a href="${DEMO_PERSONA.site}">example.com</a></div><div>${DEMO_PERSONA.phone}</div></div>`, source: "sent" };
  }

  async list(folder: Folder, search?: string, _page?: string, opts?: { everywhere?: boolean }): Promise<ListResult> {
    const s = store();
    const needle = (search || "").toLowerCase();
    // Everywhere: All Mail plus Spam and Trash.
    const everywhere = !!(opts?.everywhere && needle);
    const threads = s.threads
      .filter((t) => (everywhere ? !t.draftId && t.messages.length > 0 : inFolder(t, folder)))
      .filter((t) => !needle || JSON.stringify(t.messages.map((m) => [m.subject, m.text, m.from])).toLowerCase().includes(needle))
      .map(summarize)
      .sort((a, b) => b.date - a.date);
    return { threads };
  }

  async attachment(messageId: string, partId: string): Promise<AttachmentFile | null> {
    const kept = sentFiles().get(messageId)?.[Number(partId) - 1];
    if (kept) return { filename: kept.filename, mimeType: kept.mimeType, data: kept.data };
    const f = DEMO_FILES[messageId]?.[Number(partId) - 1];
    return f ? { filename: f.filename, mimeType: f.mimeType, data: f.data() } : null;
  }

  async summaries(ids: string[]): Promise<ThreadSummary[]> {
    const s = store();
    return ids.map((id) => s.threads.find((t) => t.id === id)).filter((t): t is DemoThread => !!t && !t.draftId && t.messages.length > 0).map(summarize);
  }

  async threadMeta(id: string): Promise<ThreadMeta | null> {
    const t = store().threads.find((x) => x.id === id);
    const msgs = t?.messages.filter((m) => !m.labels.has("DRAFT")) || [];
    if (!t || !msgs.length) return null;
    const labels = new Set(msgs.flatMap((m) => [...m.labels]));
    if (labels.has("TRASH")) return null;
    return { subject: msgs[0].subject, inInbox: labels.has("INBOX"), messages: msgs.map((m) => ({ date: m.date, fromMe: m.fromMe, from: m.from, to: m.to, cc: m.cc })) };
  }

  async thread(id: string): Promise<Thread> {
    const t = store().threads.find((x) => x.id === id);
    if (!t) throw new Error("Thread not found");
    const labels = new Set(t.messages.flatMap((m) => [...m.labels]));
    return {
      id: t.id,
      subject: t.messages[0].subject,
      messages: t.messages.filter((m) => !m.labels.has("DRAFT")).map(({ labels: _l, ...m }) => ({ ...m, html: stripPixels(m.html) })),
      starred: labels.has("STARRED"),
      inInbox: labels.has("INBOX"),
      unread: labels.has("UNREAD"),
      label: autoLabel(labels, t.messages.some((m) => !m.fromMe && !!m.unsub)),
      unsubscribable: t.messages.some((m) => !m.fromMe && !!m.unsub),
    };
  }

  async act(ids: string[], action: ThreadAction): Promise<void> {
    for (const t of store().threads.filter((x) => ids.includes(x.id))) {
      const all = (fn: (l: Set<string>) => void) => t.messages.forEach((m) => fn(m.labels));
      const last = t.messages[t.messages.length - 1].labels;
      switch (action) {
        case "done":
          all((l) => (l.delete("INBOX"), l.delete("FOLLOWUP")));
          break;
        case "undone":
          last.add("INBOX");
          break;
        case "star":
          last.add("STARRED");
          break;
        case "unstar":
          all((l) => l.delete("STARRED"));
          break;
        case "read":
          all((l) => l.delete("UNREAD"));
          break;
        case "unread":
          last.add("UNREAD");
          break;
        case "trash":
          all((l) => l.add("TRASH"));
          break;
        case "untrash":
          all((l) => l.delete("TRASH"));
          break;
        case "spam":
          all((l) => (l.add("SPAM"), l.delete("INBOX")));
          break;
        case "unspam":
          all((l) => l.delete("SPAM"));
          last.add("INBOX");
          break;
        case "unsubscribe":
          all((l) => (l.add("UNSUBSCRIBED"), l.delete("INBOX"), l.delete("UNREAD")));
          break;
        case "resubscribe":
          all((l) => l.delete("UNSUBSCRIBED"));
          last.add("INBOX");
          break;
        case "followup":
          all((l) => (l.add("FOLLOWUP"), l.delete("INBOX")));
          break;
        case "unfollowup":
          all((l) => l.delete("FOLLOWUP"));
          break;
      }
    }
  }

  async scanForCleanup(filter: MailFilter, max: number): Promise<{ rows: CleanupRow[]; count: number; more: boolean }> {
    const hits = store()
      .threads.filter((t) => !t.draftId && t.messages.some((m) => matchesFilter(filterMsg(m, threadStarred(t)), filter)))
      .sort((a, b) => Math.max(...b.messages.map((m) => m.date)) - Math.max(...a.messages.map((m) => m.date)));
    const rows = hits.slice(0, max).map((t) => ({
      id: t.id,
      subject: t.messages[0].subject,
      from: (t.messages.find((m) => !m.fromMe) || t.messages[0]).from.email,
      date: Math.max(...t.messages.map((m) => m.date)),
      bytes: t.messages.reduce((n, m) => n + bytesOf(m), 0),
      messages: t.messages.length,
      hasAttachment: t.messages.some((m) => m.attachments.length > 0),
    }));
    return { rows, count: hits.length, more: hits.length > max };
  }

  async deleteThreadsForever(ids: string[]): Promise<{ threads: string[]; messages: string[] }> {
    const s = store();
    const gone = s.threads.filter((t) => ids.includes(t.id));
    s.threads = s.threads.filter((t) => !ids.includes(t.id));
    return { threads: ids.slice(), messages: gone.flatMap((t) => t.messages.map((m) => m.id)) };
  }

  async deleteMatchingForever(filter: MailFilter, max: number): Promise<{ deleted: number; more: boolean }> {
    const s = store();
    let deleted = 0;
    let more = false;
    for (const t of s.threads) {
      if (t.draftId) continue;
      const starred = threadStarred(t);
      t.messages = t.messages.filter((m) => {
        if (!matchesFilter(filterMsg(m, starred), filter)) return true;
        if (deleted >= max) return (more = true);
        deleted++;
        return false;
      });
    }
    s.threads = s.threads.filter((t) => t.messages.length > 0 || t.draftId);
    return { deleted, more };
  }

  // The mailbox study reads every demo conversation in one page; the demo has no change history
  // (its actions are logged as they happen).
  async studyPage(days: number): Promise<StudyPage> {
    const since = Date.now() - days * 86400_000;
    const threads = store()
      .threads.filter((t) => !t.messages.some((m) => m.labels.has("SPAM") || m.labels.has("TRASH")) && t.messages.some((m) => m.date > since))
      .map((t) => {
        const labels = new Set(t.messages.flatMap((m) => [...m.labels]));
        return {
          id: t.id,
          inInbox: labels.has("INBOX"),
          starred: labels.has("STARRED"),
          labelled: [...labels].some((l) => l.startsWith("L:")),
          messages: t.messages.map((m) => ({
            date: m.date,
            fromMe: m.fromMe,
            from: m.from.email.toLowerCase(),
            fromName: m.from.name,
            to: [...m.to, ...m.cc].map((p) => p.email.toLowerCase()),
            unread: m.labels.has("UNREAD"),
            listId: "",
            unsubscribable: !!m.unsub,
          })),
        };
      });
    return { threads };
  }

  async textSample(kind: "sent" | "others", days: number, max: number, to?: string): Promise<TextSample[]> {
    const since = Date.now() - days * 86400_000;
    const only = (to || "").toLowerCase();
    return store()
      .threads.flatMap((t) => t.messages)
      .filter((m) => m.date > since && (kind === "sent" ? m.fromMe && (!only || [...m.to, ...m.cc].some((p) => p.email.toLowerCase() === only)) : !m.fromMe && !m.unsub && !m.labels.has("SPAM") && ![...m.labels].some((l) => /^CATEGORY_(PROMOTIONS|SOCIAL|UPDATES|FORUMS)$/.test(l))))
      .sort((a, b) => b.date - a.date)
      .slice(0, max)
      .map((m) => ({ id: m.id, date: m.date, fromMe: m.fromMe, from: m.from.email.toLowerCase(), fromName: m.from.name, to: [...m.to, ...m.cc].map((p) => p.email.toLowerCase()), subject: m.subject, text: ownWords(m.text) }));
  }

  async textsById(ids: string[]): Promise<TextSample[]> {
    const want = new Set(ids);
    return store()
      .threads.flatMap((t) => t.messages)
      .filter((m) => want.has(m.id))
      .map((m) => ({ id: m.id, date: m.date, fromMe: m.fromMe, from: m.from.email.toLowerCase(), fromName: m.from.name, to: [...m.to, ...m.cc].map((p) => p.email.toLowerCase()), subject: m.subject, text: ownWords(m.text) }));
  }

  async userLabels(): Promise<string[]> {
    return [...new Set(store().threads.flatMap((t) => t.messages.flatMap((m) => [...m.labels].filter((l) => l.startsWith("L:")).map((l) => l.slice(2)))))];
  }

  async historyId(): Promise<string> {
    return "1";
  }

  async history(): Promise<{ records: HistoryRecord[]; historyId: string }> {
    return { records: [], historyId: "1" };
  }

  async label(ids: string[], name: string, on: boolean) {
    for (const t of store().threads.filter((x) => ids.includes(x.id))) for (const m of t.messages) on ? m.labels.add(`L:${name}`) : m.labels.delete(`L:${name}`);
  }

  async unsubscribeSource(threadId: string): Promise<UnsubSource | null> {
    const t = store().threads.find((x) => x.id === threadId);
    const m = t && [...t.messages].reverse().find((x) => !x.fromMe);
    if (!t || !m) return null;
    return {
      from: m.from,
      subject: m.subject,
      listUnsubscribe: m.unsub?.header || "",
      listUnsubscribePost: m.unsub?.post || "",
      listId: "",
      html: m.html,
      queued: t.messages.some((x) => x.labels.has("UNSUBSCRIBED")),
    };
  }

  async send(mime: string, threadId?: string, draftId?: string) {
    const s = store();
    const p = parseMime(mime);
    if (draftId) s.threads = s.threads.filter((t) => t.draftId !== draftId || t.id === threadId);
    let t = threadId ? s.threads.find((x) => x.id === threadId) : undefined;
    if (!t) {
      t = { id: `t${++s.seq}`, messages: [] };
      s.threads.push(t);
    }
    t.draftId = undefined;
    t.messages = t.messages.filter((x) => !x.labels.has("DRAFT"));
    const id = `${t.id}-m${++s.seq}`;
    const kept = keepFiles(id, p);
    const m: DemoMsg = {
      id,
      threadId: t.id,
      from: ME,
      to: p.to,
      cc: p.cc,
      bcc: p.bcc,
      subject: p.subject,
      date: Date.now(),
      html: kept.html,
      text: p.html.replace(/<[^>]+>/g, " "),
      snippet: p.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140),
      fromMe: true,
      messageIdHeader: `<${t.id}-${s.seq}@demo.example>`,
      references: p.inReplyTo,
      attachments: kept.attachments,
      labels: new Set(["SENT"]),
    };
    t.messages.push(m);
    return { id: m.id, threadId: t.id };
  }

  // The demo files the clean copy and treats every per-recipient copy as delivered. The copies
  // are kept so the local test can inspect what each recipient would receive.
  async sendSeparately(m: SeparateSend, threadId?: string, draftId?: string): Promise<SeparateResult> {
    const filed = await this.send(m.clean, threadId, draftId);
    const g = globalThis as unknown as { __smDemoOutbox?: { rcpt: string; mime: string }[] };
    (g.__smDemoOutbox ??= []).push(...m.copies);
    return { ...filed, delivered: m.copies.map((c) => c.rcpt), failed: [], extraSentCopies: 0 };
  }

  async sentInInbox(): Promise<SentInInboxPage> {
    const threads = store()
      .threads.filter((t) => !t.draftId && inFolder(t, "inbox") && t.messages.some((m) => m.fromMe))
      .map((t) => ({ id: t.id, subject: t.messages[0].subject, messages: t.messages.map((m) => ({ date: m.date, fromMe: m.fromMe })) }));
    return { threads, next: null, total: threads.length };
  }

  async saveDraft(mime: string, threadId?: string, draftId?: string) {
    const s = store();
    const p = parseMime(mime);
    const id = draftId || `d${++s.seq}`;
    let t = s.threads.find((x) => x.draftId === id);
    if (!t) {
      t = { id: threadId || `t${++s.seq}`, messages: [], draftId: id };
      if (!threadId) s.threads.push(t);
      else {
        // A reply draft is shown in Drafts as its own row.
        t = { id: `${threadId}-draft-${id}`, messages: [], draftId: id };
        s.threads.push(t);
      }
    }
    // Like Gmail, every save is a new message (new id); the old one's files go with it.
    const old = t.messages[0]?.id;
    if (old) sentFiles().delete(old);
    const messageId = `${t.id}-m${++s.seq}`;
    const kept = keepFiles(messageId, p);
    t.messages = [
      {
        ...msg(t.id, 0, ME, p.subject || "(no subject)", p.html.replace(/<[^>]+>/g, " "), 0, ["DRAFT"]),
        id: messageId,
        to: p.to,
        cc: p.cc,
        html: p.html,
        attachments: kept.attachments,
        labels: new Set(["DRAFT"]),
      },
    ];
    (t as DemoThread & { bcc?: Person[] }).bcc = p.bcc;
    return { draftId: id, messageId, threadId: t.id.split("-draft-")[0] };
  }

  async getDraft(draftId: string) {
    const t = store().threads.find((x) => x.draftId === draftId);
    if (!t) throw new HttpError(404, "Draft not found"); // as Gmail answers
    const m = t.messages[0];
    const reply = t.id.includes("-draft-");
    const files = sentFiles().get(m.id) || [];
    const attachments: OutgoingFile[] = files.map((f, i) => {
      const inline = !!f.cid && m.html.includes(`cid:${f.cid}`);
      return { id: inline ? f.cid! : `g${i}-${i + 1}`, filename: f.filename, mimeType: f.mimeType, size: f.data.byteLength, inline, source: { kind: "gmail", messageId: m.id, partId: String(i + 1) } };
    });
    const html = cidToComposer(m.html, (cid) => {
      const i = files.findIndex((f) => f.cid === cid);
      return i < 0 ? null : attachmentUrl("", m.id, String(i + 1));
    });
    const bcc = (t as DemoThread & { bcc?: Person[] }).bcc || [];
    return { to: m.to, cc: m.cc, bcc, subject: m.subject, html, threadId: t.id.split("-draft-")[0], inReplyTo: reply ? `<${t.id.split("-draft-")[0]}@demo.example>` : "", references: "", attachments };
  }

  async deleteDraft(draftId: string) {
    const s = store();
    s.threads = s.threads.filter((t) => t.draftId !== draftId);
  }
}
