"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import type { ReviewDiff } from "@/lib/diff.ts";
import { firstLine, type QueueItem } from "@/lib/queue.ts";
import { formatSize } from "@/lib/attachments.ts";
import { listDate, openDate } from "./format.ts";
import { Icon } from "./icons.tsx";
import { APP_NAME } from "@/lib/brand.ts";
import { sendTimeShort } from "@/lib/sendlater.ts";

// When an item the owner scheduled goes (Send later on an agent's draft), in this browser's time zone.
const scheduledAt = (i: QueueItem) => i.result?.scheduled?.at ?? null;
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// The agent review queue (G then Q): every email an agent wrote for the owner, waiting first, then what
// happened to the rest. Enter opens a waiting one in the composer; ⌘⇧E sends it back, ⌘⇧, discards.

const who = (m: QueueItem["mail"]) => [...m.to, ...m.cc].map((p) => p.name || p.email).join(", ") || "(no recipients)";

// "v2 · revised after your note: 'shorter'" for an item the agent revised.
export function revisedLine(i: QueueItem): string {
  if (i.version < 2) return "";
  return `v${i.version} · ${i.agent} revised${i.revisedAfter ? ` after your note: “${i.revisedAfter}”` : ""}`;
}

export function statusLine(i: QueueItem): string {
  switch (i.status) {
    case "waiting":
      return i.kind === "send_request" ? "Wants to send" : "Draft";
    case "sent":
      return i.result?.elsewhere ? `Sent outside ${APP_NAME}` : `Sent${i.decidedAt ? ` ${listDate(i.decidedAt)}` : ""}`;
    case "returned":
      return "Sent back";
    case "discarded":
      return i.result?.elsewhere ? `Deleted outside ${APP_NAME}` : "Discarded";
    case "superseded":
      return "Replaced";
    case "failed":
      return "Failed";
    case "sending":
      return "Sending…";
    case "scheduled": {
      const at = scheduledAt(i);
      return at ? `Sends ${sendTimeShort(at, Date.now(), localZone())}` : "Scheduled";
    }
  }
}

type Props = {
  items: QueueItem[];
  cursor: number;
  loading: boolean;
  onOpen: (i: number) => void;
  onHover: (i: number) => void;
  onSendBack: (i: number) => void;
  onDiscard: (i: number) => void;
};

export function AgentDrafts({ items, cursor, loading, onOpen, onHover, onSendBack, onDiscard }: Props) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);
  if (!items.length)
    return (
      <div className="list-empty agent-empty">
        {loading ? (
          "Loading…"
        ) : (
          <>
            <strong>No agent drafts</strong>
            <span>When Codex, Claude or another agent writes an email for you through {APP_NAME}, it waits here for you to read, edit, send or send back.</span>
          </>
        )}
      </div>
    );
  const firstDone = items.findIndex((i) => i.status !== "waiting");
  return (
    <div className="list agent-list" ref={list}>
      {items.map((it, i) => {
        const open = it.status === "waiting" || it.status === "returned";
        return (
          <Fragment key={it.id}>
            {i === 0 && it.status === "waiting" && <div className="day-heading">Waiting for you</div>}
            {i === firstDone && <div className="day-heading">Handled</div>}
            <div
              data-i={i}
              className={["row", "agent-row-item", i === cursor ? "active" : "", it.status === "waiting" ? "unread" : "decided"].join(" ")}
              onClick={() => onOpen(i)}
              onMouseMove={() => i !== cursor && onHover(i)}
            >
              <span className="dot" aria-hidden />
              <span className="who">
                <span className="agent-chip" title={`Written by ${it.requestedBy || "an agent"}`}>
                  {it.agent}
                </span>
                <span className="agent-to">{who(it.mail)}</span>
              </span>
              <span className="what">
                <span className={`agent-kind k-${it.status === "waiting" ? it.kind : it.status}`}>{statusLine(it)}</span>
                <span className="subj">{it.mail.subject || "(no subject)"}</span>
                <span className="snip">
                  {it.status === "returned" && it.note
                    ? `Your note: ${it.note}`
                    : it.status === "waiting" && it.version > 1
                      ? `${revisedLine(it)} · ${firstLine(it.mail.html)}`
                      : it.status === "sent" && it.diff?.edited
                        ? `${it.diff.summary[0].toUpperCase()}${it.diff.summary.slice(1)} · ${firstLine((it.mail.html))}`
                        : firstLine(it.mail.html)}
                </span>
              </span>
              <span className="meta">
                {(it.mail.attachments || []).some((f) => !f.inline) && (
                  <span className="row-remind" title="Has files">
                    <Icon name="paperclip" size={13} />
                  </span>
                )}
                <span className="date">{listDate(it.decidedAt || it.createdAt)}</span>
                {open && (
                  <span className="row-actions">
                    <button
                      title="Send back with a note (⌘⇧E)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSendBack(i);
                      }}
                    >
                      <Icon name="reply" />
                    </button>
                    <button
                      title="Discard (⌘⇧,)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDiscard(i);
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                  </span>
                )}
              </span>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

// The right-hand panel in Agent drafts: the highlighted item as it would go out.
export function AgentPreview({
  item,
  onOpen,
  onSendBack,
  onDiscard,
}: {
  item: QueueItem | undefined;
  onOpen?: (item: QueueItem) => void;
  onSendBack?: (item: QueueItem) => void;
  onDiscard?: (item: QueueItem) => void;
}) {
  const [showDiff, setShowDiff] = useState(false);
  useEffect(() => setShowDiff(false), [item?.id]);
  if (!item) return <aside className="contact-panel agent-preview" />;
  const m = item.mail;
  const names = (ps: { name: string; email: string }[]) => ps.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(", ");
  const files = (m.attachments || []).filter((f) => !f.inline);
  const actionable = item.status === "waiting" || item.status === "scheduled" || item.status === "returned";
  return (
    <aside className="contact-panel agent-preview">
      <div className="agent-preview-head">
        <span className="agent-chip">{item.agent}</span>
        <span className={`agent-kind k-${item.status === "waiting" ? item.kind : item.status}`}>{statusLine(item)}</span>
      </div>
      <h3>{m.subject || "(no subject)"}</h3>
      {actionable && (onOpen || onSendBack || onDiscard) && (
        <div className="agent-preview-actions">
          {onOpen && (
            <button className="btn primary" onClick={() => onOpen(item)}>
              {item.status === "scheduled" ? "Open & reschedule" : "Open to edit & send"}
            </button>
          )}
          {onSendBack && item.status === "waiting" && (
            <button className="btn ghost" onClick={() => onSendBack(item)}>
              Send back…
            </button>
          )}
          {onDiscard && item.status !== "scheduled" && (
            <button className="btn ghost" onClick={() => onDiscard(item)}>
              Discard
            </button>
          )}
        </div>
      )}
      <dl className="approve-fields">
        <dt>From</dt>
        <dd>{item.account}</dd>
        <dt>To</dt>
        <dd>{names(m.to) || "—"}</dd>
        {m.cc.length > 0 && (
          <>
            <dt>Cc</dt>
            <dd>{names(m.cc)}</dd>
          </>
        )}
        {files.length > 0 && (
          <>
            <dt>Files</dt>
            <dd>{files.map((f) => `${f.filename} (${formatSize(f.size)})`).join(", ")}</dd>
          </>
        )}
        <dt>Written</dt>
        <dd>
          {openDate(item.createdAt)} by {item.requestedBy || "an agent"}
        </dd>
      </dl>
      {item.status === "returned" && item.note && <p className="agent-note">Your note: {item.note}</p>}
      {item.version > 1 && item.status === "waiting" && <p className="agent-note">{revisedLine(item)}</p>}
      {item.status === "sent" && item.diff && (
        <p className="agent-sent-line">
          Sent · {item.diff.summary}
          {item.diff.edited && (
            <button className="link-btn" onClick={() => setShowDiff((v) => !v)}>
              {showDiff ? "Hide changes" : "View changes"}
            </button>
          )}
        </p>
      )}
      {showDiff && item.diff && <DiffView diff={item.diff} />}
      {item.status === "sent" && item.diff?.edited && <p className="muted agent-hint">As {item.agent} wrote it:</p>}
      <iframe
        className="approve-body"
        sandbox=""
        title="Email preview"
        srcDoc={`<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>:root{color-scheme:light dark}body{margin:0;font:13.5px/1.55 -apple-system,BlinkMacSystemFont,Inter,sans-serif;color:#1d1d1f;background:transparent}@media(prefers-color-scheme:dark){body{color:#e8e6e1}a{color:#5ec289}blockquote{color:#9b9d99;border-left-color:#3a3e3a}}a{color:#004D2B}blockquote{color:#666;border-left:2px solid #ddd;margin:0 0 0 .6em;padding-left:.8em}img{max-width:100%}</style></head><body>${m.html}${m.quoteHtml || ""}</body></html>`}
      />
      {item.status === "waiting" && <p className="muted agent-hint">Enter opens it to edit and send.</p>}
      {item.status === "scheduled" && <p className="muted agent-hint">Scheduled by you. Enter opens it to change it; it stays off the schedule while it is open.</p>}
      {item.status === "failed" && <p className="agent-note">{item.result?.error || (item.result?.failed || []).map((f) => `${f.rcpt}: ${f.error}`).join("; ")}</p>}
    </aside>
  );
}

// "Send back to Codex": what should change. ⌘↵ sends it back, esc cancels.
export function SendBackBox({ agent, onDone }: { agent: string; onDone: (note: string | null) => void }) {
  const [note, setNote] = useState("");
  return (
    <div className="overlay" onMouseDown={() => onDone(null)}>
      <div
        className="sendback"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onDone(null);
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), onDone(note));
        }}
      >
        <h2>Send back to {agent}</h2>
        <p className="muted">Say what to change. {agent} sees your note and can revise the draft; nothing is sent.</p>
        <textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Shorter, and don't mention pricing yet" rows={4} />
        <div className="sendback-actions">
          <button className="btn primary" onClick={() => onDone(note)}>
            Send back <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          <button className="btn ghost" onClick={() => onDone(null)}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// The owner's edits to an agent's draft, paragraph by paragraph: struck-through words were the agent's.
export function DiffView({ diff }: { diff: ReviewDiff }) {
  return (
    <div className="diff-view">
      {diff.subject && (
        <p>
          <span className="muted">Subject: </span>
          <del>{diff.subject.before}</del> <ins>{diff.subject.after}</ins>
        </p>
      )}
      {diff.recipientsAdded.length > 0 && <p className="muted">Added {diff.recipientsAdded.join(", ")}</p>}
      {diff.recipientsRemoved.length > 0 && <p className="muted">Removed {diff.recipientsRemoved.join(", ")}</p>}
      {diff.paragraphs.map((p, i) =>
        p.op === "same" ? (
          <p key={i} className="diff-same">
            {p.text}
          </p>
        ) : p.op === "changed" ? (
          <p key={i}>
            <del>{p.before}</del>
            <ins>{p.after}</ins>
          </p>
        ) : p.op === "added" ? (
          <p key={i}>
            <ins>{p.text}</ins>
          </p>
        ) : (
          <p key={i}>
            <del>{p.text}</del>
          </p>
        ),
      )}
    </div>
  );
}
