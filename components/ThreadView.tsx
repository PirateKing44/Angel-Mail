"use client";
import { useEffect, useRef, useState } from "react";
import type { Attachment, Message, Person, ReadStatus, ReminderInfo, Thread } from "@/lib/types.ts";
import { addressGroups, publicRecipients } from "@/lib/messagepeople.ts";
import { copyText } from "./clipboard.ts";
import { AttachmentCards } from "./Attachments.tsx";
import { ReadBadge } from "./ReadBadge.tsx";
import { listDate, name } from "./format.ts";
import { InviteCard } from "./InviteCard.tsx";
import { Icon } from "./icons.tsx";
import { reminderTitle } from "./ThreadList.tsx";
import { addMinutes, findMeetingTime, whenLabel } from "@/lib/meeting.ts";

type PeopleActions = {
  onContact: (person: Person) => void;
  onNotice: (message: string) => void;
};

type Props = PeopleActions & {
  thread: Thread | null;
  status: Record<string, ReadStatus>;
  loading: boolean;
  onBack: () => void;
  onAction: (a: "done" | "remind" | "reply" | "replyAll" | "forward" | "star" | "trash" | "notSpam" | "shred" | "schedule" | "unsubscribe" | "palette" | "next" | "prev" | "allFiles") => void;
  calendar: CalendarCtx; // the inbox being read, for answering invitations
  reminder?: ReminderInfo | null;
  onCancelReminder: () => void;
  onAttachment: (items: Attachment[], index: number) => void; // preview or download (Attachments.tsx)
  onDownload: (a: Attachment) => void;
  trashFolder?: boolean; // in Trash or Spam: Shred is "Delete forever"
  spam?: boolean; // in Spam: Not spam takes the place of Schedule, and of Trash in the phone's bar
};

type Files = { onOpen: (items: Attachment[], index: number) => void; onDownload: (a: Attachment) => void };

type CalendarCtx = { me: string; isPrimary: boolean; desktopApp: boolean };

export function ThreadView({ thread, onContact, onNotice, status, loading, onBack, onAction, calendar, reminder, onCancelReminder, onAttachment, onDownload, trashFolder, spam }: Props) {
  const files: Files = { onOpen: onAttachment, onDownload };
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!thread) return;
    // Latest message open; earlier ones collapsed. A reminder note another app filed
    // isn't a message to read, so the one before it opens.
    setExpanded(new Set(thread.messages.filter((m) => !m.reminderNote).slice(-1).map((m) => m.id)));
  }, [thread?.id, thread?.messages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!thread) return <div className="thread empty">{loading ? "Loading…" : ""}</div>;
  const fileCount = thread.messages.reduce((n, m) => n + (m.reminderNote ? 0 : m.attachments.length), 0);

  return (
    <div className="thread">
      {/* The header: back, the subject with its chip, and icon actions beside it. Reply,
          Forward, Trash and Schedule stay on their keys, in ⌘K and under the messages. */}
      <div className="thread-head">
        <button className="icon-btn thread-back" onClick={onBack} title="Back (esc)">
          <Icon name="back" />
        </button>
        <h1 className="thread-subject">
          {thread.subject}
          {thread.label && <span className={`label-chip l-${thread.label}`}>{thread.label}</span>}
        </h1>
        <div className="thread-tools">
          <button className="icon-btn wide-only" onClick={() => onAction("done")} title="Mark Done (E)">
            <Icon name="check" />
          </button>
          <button className={reminder?.status === "pending" ? "icon-btn reminded" : "icon-btn"} onClick={() => onAction("remind")} title={reminder?.status === "pending" ? `${reminderTitle(reminder)} · change (H)` : "Remind Me (H)"}>
            <Icon name="clock" />
          </button>
          <button className={thread.starred ? "icon-btn starred" : "icon-btn"} onClick={() => onAction("star")} title={thread.starred ? "Unstar (S)" : "Star (S)"}>
            <Icon name="star" fill={thread.starred} />
          </button>
          {fileCount > 0 && (
            <button className="icon-btn thread-files" onClick={() => onAction("allFiles")} title={`${fileCount} ${fileCount === 1 ? "file" : "files"} in this conversation (⌘⇧O)`} aria-label="All files">
              <Icon name="paperclip" />
              <span className="thread-files-count">{fileCount}</span>
            </button>
          )}
          <button className="icon-btn" onClick={() => onAction("palette")} title="Command (⌘K)">
            <Icon name="bolt" />
          </button>
          <button className="icon-btn wide-only" onClick={() => onAction("prev")} title="Previous conversation (K)">
            <Icon name="up" />
          </button>
          <button className="icon-btn wide-only" onClick={() => onAction("next")} title="Next conversation (J)">
            <Icon name="down" />
          </button>
        </div>
      </div>
      {thread.unsubscribable && (
        <button className="link-btn thread-unsub" onClick={() => onAction("unsubscribe")} title="Unsubscribe and mark Done (⌘D)">
          Unsubscribe
        </button>
      )}
      <div className="messages">
        {thread.messages.map((m) =>
          m.reminderNote ? (
            // Another mail app can file its own reminder note in the thread; show it as a quiet row.
            <div key={m.id} className="reminder-row" title="Reminder set in another mail app (not a person: Reply goes to the conversation)">
              <span>Reminder returned (another app)</span>
              <span className="date">{listDate(m.date)}</span>
            </div>
          ) : expanded.has(m.id) ? (
            <MessageCard
              key={m.id} m={m} status={status[m.id]} calendar={calendar} files={files}
              onContact={onContact} onNotice={onNotice}
              onCollapse={() => setExpanded((s) => {
                const next = new Set(s);
                next.delete(m.id);
                return next;
              })}
            />
          ) : (
            <button key={m.id} className="message collapsed" onClick={() => setExpanded((s) => new Set(s).add(m.id))}>
              <span className="from" onMouseEnter={() => onContact(m.from)}>
                <Avatar person={m.from} me={m.fromMe} size={22} />
                {m.fromMe ? "Me" : name(m.from)}
                {m.fromMe && status[m.id] && <ReadBadge status={status[m.id]} />}
              </span>
              <span className="snip">{m.snippet}</span>
              <span className="date">
                {m.attachments.length > 0 && (
                  <span className="clip" title={m.attachments.map((a) => a.filename).join(", ")}>
                    <Icon name="paperclip" size={13} />
                  </span>
                )}
                {listDate(m.date)}
              </span>
            </button>
          ),
        )}
        <ProposedTime thread={thread} onCreate={() => onAction("schedule")} />
        <ReminderRow thread={thread} reminder={reminder} onChange={() => onAction("remind")} onCancel={onCancelReminder} />
        {/* The iPhone's bottom bar as pills: Reply all is the green one, as its round button is. */}
        <div className="thread-reply">
          <button className="primary" onClick={() => onAction("replyAll")}>
            <Icon name="replyAll" size={15} /> Reply all <kbd>↵</kbd>
          </button>
          <button onClick={() => onAction("reply")}>
            <Icon name="reply" size={15} /> Reply <kbd>R</kbd>
          </button>
          <button onClick={() => onAction("forward")}>
            <Icon name="forward" size={15} /> Forward <kbd>F</kbd>
          </button>
          <span className="spacer" />
          {/* In Spam, Not spam takes Schedule's place: the row has no room for both. */}
          {spam ? (
            <button onClick={() => onAction("notSpam")} title="Not spam: move to the Inbox (⌘⇧1)">
              <Icon name="inbox" size={15} /> Not spam
            </button>
          ) : (
            <button onClick={() => onAction("schedule")}>
              <Icon name="calendar" size={15} /> Schedule <kbd>B</kbd>
            </button>
          )}
          {!trashFolder && (
            <button onClick={() => onAction("trash")}>
              <Icon name="trash" size={15} /> Trash <kbd>#</kbd>
            </button>
          )}
          <button className="danger" onClick={() => onAction("shred")} title={trashFolder ? "Delete forever, now" : "Delete forever, skipping Trash"}>
            <Icon name="shred" size={15} /> {trashFolder ? "Delete forever" : "Shred"} <kbd>⌘⌫</kbd>
          </button>
        </div>
      </div>
      {/* iPhone: the actions sit in a floating bar at the bottom, within thumb reach. */}
      <div className="phone-bar thread-bar">
        <div className="phone-tabs">
          <button onClick={() => onAction("done")} aria-label="Mark Done">
            <Icon name="check" size={22} />
          </button>
          <button onClick={() => onAction("remind")} aria-label="Remind Me">
            <Icon name="clock" size={22} />
          </button>
          {spam ? (
            <button onClick={() => onAction("notSpam")} aria-label="Not spam: move to Inbox">
              <Icon name="inbox" size={22} />
            </button>
          ) : (
            <button onClick={() => onAction("trash")} aria-label="Trash">
              <Icon name="trash" size={22} />
            </button>
          )}
          <button onClick={() => onAction("schedule")} aria-label="Schedule">
            <Icon name="calendar" size={22} />
          </button>
          <button onClick={() => onAction("forward")} aria-label="Forward">
            <Icon name="forward" size={22} />
          </button>
          <button onClick={() => onAction("reply")} aria-label="Reply">
            <Icon name="reply" size={22} />
          </button>
        </div>
        <button className="phone-compose" onClick={() => onAction("replyAll")} aria-label="Reply all">
          <Icon name="replyAll" size={24} />
        </button>
      </div>
    </div>
  );
}

// Under the messages: a grey "Auto reminder returned · 8:00 AM" once it came back
// (until someone writes again), or when a waiting reminder will bring the conversation back.
function ReminderRow({ thread, reminder, onChange, onCancel }: { thread: Thread; reminder?: ReminderInfo | null; onChange: () => void; onCancel: () => void }) {
  if (!reminder) return null;
  const lastAt = Math.max(...thread.messages.filter((m) => !m.reminderNote).map((m) => m.date));
  if (reminder.status === "returned" && reminder.returnedAt && reminder.returnedAt >= lastAt)
    return (
      <div className="reminder-row">
        <span>{reminder.returnedTo === "followup" ? "No reply · moved to Follow up" : reminder.auto ? "Auto reminder returned" : "Reminder returned"}</span>
        <span className="date">{listDate(reminder.returnedAt)}</span>
      </div>
    );
  if (reminder.status !== "pending") return null;
  return (
    <div className="reminder-row waiting">
      <Icon name="clock" size={14} />
      <span>{reminderTitle(reminder)}</span>
      <span className="spacer" />
      <button className="link-btn" onClick={onChange}>
        Change <kbd>H</kbd>
      </button>
      <button className="link-btn" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function MessageAddresses({ m, onContact, onNotice }: PeopleActions & { m: Message }) {
  const recipients = publicRecipients(m);
  const fields = m.to.length && m.cc.length ? "To and Cc" : m.to.length ? "To" : "Cc";
  async function copy(text: string, success: string) {
    onNotice((await copyText(text)) ? success : "Couldn't copy. Select the address and copy it manually.");
  }
  return (
    <div className="message-addresses">
      <dl>
        {addressGroups(m).map(([label, people]) => (
          <div className="address-group" key={label}>
            <dt>{label}</dt>
            <dd>
              {people.map((p, i) => (
                <div className="address-row" key={i}>
                  <span className="address-text" onMouseEnter={() => onContact(p)}>
                    {p.name && p.name !== p.email && <bdi>{p.name}</bdi>}
                    <bdi className="address-email">{p.email}</bdi>
                  </span>
                  {p.email && (
                    <button
                      className="icon-btn" title={`Copy ${p.email}`} aria-label={`Copy ${p.email}`}
                      onFocus={() => onContact(p)} onClick={() => copy(p.email, `Copied ${p.email}`)}
                    >
                      <Icon name="copy" size={15} />
                    </button>
                  )}
                </div>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {recipients.length > 1 && (
        <button className="link-btn copy-recipients" onClick={() => copy(recipients.join(", "), `Copied ${recipients.length} addresses`)}>
          <Icon name="copy" size={13} /> Copy {fields} addresses
        </button>
      )}
    </div>
  );
}

function MessageCard({ m, status, calendar, files, onCollapse, onContact, onNotice }: PeopleActions & { m: Message; status?: ReadStatus; calendar: CalendarCtx; files: Files; onCollapse: () => void }) {
  const [original, setOriginal] = useState(false);
  const [details, setDetails] = useState(false);
  const recipients = [...m.to, ...m.cc];
  return (
    <div className="message open">
      <div className="message-head">
        <button className="message-summary" aria-expanded={details} onClick={() => setDetails(!details)}
          title={details ? "Hide address details" : "Show address details"}>
          <Avatar person={m.from} me={m.fromMe} size={36} />
          <span className="message-who">
            <span className="message-sender" onMouseEnter={() => onContact(m.from)}>{m.fromMe ? "Me" : name(m.from)}</span>
            <span className="message-to">
              <span className="message-names">
                {recipients.length ? "to " : "Details"}
                {recipients.map((p, i) => (
                  <span key={i}>
                    {i > 0 && ", "}
                    <bdi onMouseEnter={() => onContact(p)}>
                      {p.email.toLowerCase() === calendar.me.toLowerCase() ? "me" : name(p).split(/\s+/)[0]}
                    </bdi>
                  </span>
                ))}
              </span>
              <Icon name={details ? "up" : "down"} size={13} />
            </span>
          </span>
        </button>
        <span className="date">{new Date(m.date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
        <button className="icon-btn message-collapse" title="Collapse message" aria-label="Collapse message" onClick={onCollapse}>
          <Icon name="minus" />
        </button>
      </div>
      {details && <MessageAddresses m={m} onContact={onContact} onNotice={onNotice} />}
      {/* The files come first, under who sent it, so a long email doesn't hide them at the bottom. */}
      {m.attachments.length > 0 && <AttachmentCards items={m.attachments} top onOpen={(i) => files.onOpen(m.attachments, i)} onDownload={files.onDownload} />}
      {m.invite ? (
        <>
          <InviteCard invite={m.invite} {...calendar} />
          <button className="link-btn invite-original" onClick={() => setOriginal((v) => !v)}>
            {original ? "Hide original email" : "Show original email"}
          </button>
          {original && <MessageBody html={m.html} />}
        </>
      ) : (
        <MessageBody html={m.html} />
      )}
      {m.fromMe && status && (
        <div className="opened-line">
          {readSeen(status) ? `Opened by ${openedBy(status).join(", ")}` : "Not opened yet"}
          <ReadBadge status={status} />
        </div>
      )}
    </div>
  );
}

const readSeen = (s: ReadStatus) => s.opens.length > 0 || (s.clicks || []).length > 0;

// "Opened by Sherrie, Marcus": first names of everyone whose copy was opened or clicked.
function openedBy(s: ReadStatus): string[] {
  const people = (s.copies || []).filter((c) => c.opens > 0 || c.clicks > 0).map((c) => name(c.recipient).split(/\s+/)[0]);
  if (people.length) return people;
  return [...new Set([...s.opens.map((o) => o.who), ...(s.clicks || []).map((c) => c.who)])];
}

// A coloured initial, steady per address, as on the iPhone. The owner's own messages are green.
const TINTS = ["#2f9e5b", "#1a9aa0", "#5856d6", "#e8873a", "#d6457a", "#9b59b6", "#a2845e", "#2f7fd6", "#3fb59a", "#2aa7c9"];
export function Avatar({ person, me, size }: { person: { name: string; email: string }; me?: boolean; size: number }) {
  const key = person.email.toLowerCase();
  const tint = me ? "var(--accent)" : TINTS[[...key].reduce((n, ch) => n + ch.charCodeAt(0), 0) % TINTS.length];
  const letter = (me ? "Me" : name(person as Person)).trim().charAt(0).toUpperCase() || "?";
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.42), background: tint }} aria-hidden>
      {letter}
    </span>
  );
}

// Email HTML renders in a sandboxed frame with scripts off; links open in a new window.
// Quoted history is hidden behind a "•••" toggle.
function MessageBody({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const [showQuote, setShowQuote] = useState(false);
  const hasQuote = /class="?gmail_quote|<blockquote/i.test(html);
  // As on the iPhone: emails written as plain prose follow dark mode; designed ones (tables, their
  // own colours) keep their light page, shown as a card.
  const designed = /<table|bgcolor|background(-color)?\s*:|[^-]color\s*:/i.test(html);
  const scheme = designed
    ? `<meta name="color-scheme" content="light"><style>@media (prefers-color-scheme:dark){body{padding:14px}}</style>`
    : `<meta name="color-scheme" content="light dark"><style>@media (prefers-color-scheme:dark){body{color:#ecebe6}a{color:#5cb88a}blockquote{border-left-color:#3a3f3b;color:#9a978f}}</style>`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    body{margin:0;display:flow-root;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#1d1d1f;word-wrap:break-word;overflow-wrap:anywhere}
    img{max-width:100%;height:auto} blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #ddd;color:#666}
    pre{white-space:pre-wrap} a{color:#004D2B}
    body:not(.quotes) .gmail_quote, body:not(.quotes) blockquote[type=cite], body:not(.quotes) > blockquote:last-child{display:none}
  </style>${scheme}</head><body>${html}</body></html>`;
  const fit = () => {
    const d = ref.current?.contentDocument;
    if (!d?.body) return;
    // The body is flow-root, so its scrollHeight includes child margins; the range covers content
    // that overflows a body some newsletters pin to a fixed height.
    const range = d.createRange();
    range.selectNodeContents(d.body);
    const h = Math.max(d.body.scrollHeight, range.getBoundingClientRect().bottom);
    setHeight(Math.max(24, Math.ceil(h) + 4));
  };
  const showQuoteRef = useRef(showQuote);
  showQuoteRef.current = showQuote;

  // Measure as soon as the email's text is in the frame, then keep measuring whenever its size
  // changes: images, fonts and tables often settle after the first paint, and cached images fire no
  // event we can catch in time (a newsletter rendered 84px tall, 2026-10-14). Don't wait for the
  // frame's load event: it waits for every picture in the email, and one slow image server (often a
  // tracking pixel) left the email cut off at the starting 80px (2026-11-17).
  useEffect(() => {
    const f = ref.current;
    if (!f) return;
    let ro: ResizeObserver | null = null;
    let ready: Document | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const setup = (d: Document, w: Window & typeof globalThis) => {
      ready?.removeEventListener("load", fit, true);
      ready = d;
      d.body.classList.toggle("quotes", showQuoteRef.current);
      // After a click inside the email the keyboard belongs to this frame; pass keys up so Enter
      // (Reply all), Esc, E and the rest still work. Copy and select-all stay with the frame.
      const marked = d as Document & { __smKeys?: boolean };
      if (!marked.__smKeys) {
        marked.__smKeys = true;
        d.addEventListener("keydown", (e) => {
          if ((e.metaKey || e.ctrlKey) && /^[ac]$/i.test(e.key)) return;
          const fwd = new KeyboardEvent("keydown", { key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
          if (!window.dispatchEvent(fwd)) e.preventDefault();
        });
      }
      ro?.disconnect();
      ro = new w.ResizeObserver(() => fit());
      ro.observe(d.body);
      ro.observe(d.documentElement);
      d.addEventListener("load", fit, true); // any image that finishes later
    };
    // Set up on the frame's current document once it is parsed (the email's, not the empty one the
    // frame starts with); a new one (a changed email, or the frame moved and reloaded) is set up again.
    const check = () => {
      const d = f.contentDocument;
      const w = f.contentWindow as (Window & typeof globalThis) | null;
      if (!d?.body || !w || d.URL === "about:blank" || d.readyState === "loading") return;
      if (d !== ready) setup(d, w);
      fit();
    };
    f.addEventListener("load", check);
    check();
    // Look early and often while the email is parsed, then re-measure a few times while newsletters settle.
    for (const ms of [0, 16, 50, 100, 150, 250, 400, 800, 1500, 3000, 6000]) timers.push(setTimeout(check, ms));
    return () => {
      f.removeEventListener("load", check);
      ready?.removeEventListener("load", fit, true);
      ro?.disconnect();
      timers.forEach(clearTimeout);
    };
  }, [html]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const d = ref.current?.contentDocument;
    if (!d?.body) return;
    d.body.classList.toggle("quotes", showQuote);
    fit();
  }, [showQuote]);
  return (
    <>
      <iframe
        ref={ref}
        className={designed ? "message-body designed" : "message-body"}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        style={{ height }}
        title="Message"
      />
      {hasQuote && (
        <button className="quote-toggle" onClick={() => setShowQuote((v) => !v)} title={showQuote ? "Hide quoted text" : "Show quoted text"}>
          •••
        </button>
      )}
    </>
  );
}

// "Create event" under an email that proposes a time ("next Wednesday at 1:00 pm"):
// one quiet link that opens the meeting panel (B) already filled in.
function ProposedTime({ thread, onCreate }: { thread: Thread; onCreate: () => void }) {
  const last = [...thread.messages].reverse().find((m) => !m.reminderNote);
  if (!last || last.invite) return null;
  const g = findMeetingTime(last.text, last.date, Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (!g) return null;
  const start = g.time || "";
  return (
    <div className="proposed-time">
      <button className="link-btn" onClick={onCreate} title="Create a Meeting (B)">
        <Icon name="calendar" size={13} /> Create event
      </button>
      <span className="muted small">
        {start ? whenLabel(g.date, start, g.end || addMinutes(g.date, start, 30).time) : whenLabel(g.date, "10:00", "10:30").split(" · ")[0]} · from “{g.phrase}”
      </span>
    </div>
  );
}
