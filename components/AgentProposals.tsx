"use client";
import { useEffect, useRef, useState } from "react";
import { approveLabel, groupItems, splitApprove, type ItemEdit, type Proposal, type ProposalItem } from "@/lib/propose.ts";
import type { Thread } from "@/lib/types.ts";
import { getThreadData } from "./api.ts";
import { listDate } from "./format.ts";

// Agent proposals (G then P): batches of inbox work an agent (or Auto triage) suggests. Nothing
// happens until the owner approves. Every item has a switch (on by default), an action they can change
// (Done → Remind me tomorrow), and × to take it out; a Reply item shows its drafted text to edit.
// Approve runs only the items that are on ("Approve 7 of 12"); replies land in Agent drafts, never
// sent. Decided batches leave at once for History (kept 30 days). Keys: J/K move, X switches the
// item, E Done, H Remind me tomorrow, R Reply, # removes, ⌘↵ approves the batch, Z undoes.

// Waiting items in the order they are shown, across open proposals: what J/K walk through.
export function focusOrder(proposals: Proposal[]): { proposalId: string; item: ProposalItem }[] {
  return proposals
    .filter((p) => p.status === "open")
    .flatMap((p) => groupItems(p.items.filter((i) => i.status === "pending")).flatMap((g) => g.items.map((item) => ({ proposalId: p.id, item }))));
}

const STATUS: Record<ProposalItem["status"], string> = {
  pending: "",
  approved: "Working…",
  applied: "Done",
  failed: "Failed",
  dismissed: "Turned down",
  undone: "Undone",
  expired: "Expired",
};

// The action menu: what an item can become. Remind me offers the H panel's presets.
const CHOICES: { value: string; label: string; edit: ItemEdit }[] = [
  { value: "done", label: "Mark done", edit: { action: "done" } },
  { value: "remind:later today", label: "Remind me later today", edit: { action: "remind", when: "later today" } },
  { value: "remind:tomorrow", label: "Remind me tomorrow", edit: { action: "remind", when: "tomorrow" } },
  { value: "remind:this weekend", label: "Remind me this weekend", edit: { action: "remind", when: "this weekend" } },
  { value: "remind:next week", label: "Remind me next week", edit: { action: "remind", when: "next week" } },
  { value: "remind:someday", label: "Remind me someday", edit: { action: "remind", at: null } },
  { value: "reply", label: "Reply (draft)", edit: { action: "reply" } },
  { value: "unsubscribe", label: "Unsubscribe", edit: { action: "unsubscribe" } },
  { value: "star", label: "Star", edit: { action: "star" } },
  { value: "label", label: "Label…", edit: { action: "label" } },
];

// What the pill on an item says.
export function actionText(it: Pick<ProposalItem, "action" | "params">): string {
  switch (it.action) {
    case "done":
      return "Done";
    case "remind":
      return `Remind ${it.params.at == null ? "someday" : listDate(it.params.at)}`;
    case "reply":
      return "Reply";
    case "draft_reply":
      return "Reply (drafted)";
    case "unsubscribe":
      return "Unsubscribe";
    case "label":
      return `Label “${it.params.label || ""}”`;
    default:
      return it.action[0].toUpperCase() + it.action.slice(1);
  }
}

type Props = {
  proposals: Proposal[];
  history: Proposal[] | null; // null until History is opened
  historyCount: number | null; // batches in History (last 30 days)
  tab: "waiting" | "history";
  loading: boolean;
  focused: string | null; // item id
  replyFocus: string | null; // item whose reply box takes the cursor (R)
  onTab: (t: "waiting" | "history") => void;
  onFocus: (itemId: string) => void;
  onEdit: (proposalId: string, itemId: string, edit: ItemEdit) => void;
  onRemove: (proposalId: string, itemId: string) => void;
  onApprove: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
  onSettings: () => void;
  onSweep: () => void; // Sweep now (⇧T): a pass over this inbox between the scheduled ones
  sweeping: boolean;
};

export function AgentProposals(props: Props) {
  const { proposals, history, historyCount, tab, loading, focused, onTab, onSettings, onSweep, sweeping } = props;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) list.current?.querySelector<HTMLElement>(`[data-item="${focused}"]`)?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const open = proposals.filter((p) => p.status === "open");
  const shown = tab === "history" ? history || [] : open;
  return (
    <div className="list proposals" ref={list}>
      <div className="proposal-tabs">
        <button className={tab === "waiting" ? "active" : ""} onClick={() => onTab("waiting")}>
          Waiting{open.length ? <span className="nav-count">{open.length}</span> : null}
        </button>
        <button className={tab === "history" ? "active" : ""} onClick={() => onTab("history")}>
          History{historyCount ? <span className="muted">{historyCount}</span> : null}
        </button>
        <span className="spacer" />
        <button className="btn ghost proposal-settings" onClick={onSweep} disabled={sweeping} title="Sort this inbox and draft the replies it needs, now (⇧T)">
          {sweeping ? "Sweeping…" : "Sweep now"}
        </button>
        <button className="btn ghost proposal-settings" onClick={onSettings} title="Scheduled passes over your inboxes">
          Auto triage…
        </button>
      </div>
      {sweeping && (
        <div className="sweep-banner" role="status">
          <span className="welcome-pulse" aria-hidden="true" />
          <div>
            <strong>Sweeping your inbox…</strong>
            <span className="muted">Reading new conversations, sorting noise, and drafting replies in your voice.</span>
          </div>
        </div>
      )}
      {!shown.length ? (
        <div className="list-empty agent-empty">
          {loading || (tab === "history" && !history) ? (
            "Loading…"
          ) : tab === "history" ? (
            <>
              <strong>No history yet</strong>
              <span>Batches you approve or turn down move here and are kept for 30 days.</span>
            </>
          ) : (
            <>
              <strong>Nothing waiting</strong>
              <span>
                When an agent or Auto triage suggests inbox work (archive these, unsubscribe from those, reply to her), it waits here for your OK. Press <kbd>⇧T</kbd> to sweep your inbox now.
              </span>
            </>
          )}
        </div>
      ) : (
        shown.map((p) => (tab === "history" ? <HistoryCard key={p.id} p={p} /> : <ProposalCard key={p.id} p={p} {...props} />))
      )}
    </div>
  );
}

function ModelTag({ p }: { p: Proposal }) {
  if (p.source !== "auto") return null;
  return (
    <span className="proposal-model" title={`Auto triage, made by ${p.model || p.requestedBy}`}>
      Auto · {p.model || p.requestedBy}
    </span>
  );
}

function ProposalCard({ p, focused, onFocus, onEdit, onRemove, onApprove, onDismiss, replyFocus }: Props & { p: Proposal }) {
  const waiting = p.items.filter((i) => i.status === "pending");
  const { approve } = splitApprove(p.items);
  const toggleGroup = (items: ProposalItem[], included: boolean) => {
    for (const it of items) {
      if (it.included !== included) onEdit(p.id, it.id, { included });
    }
  };
  return (
    <section className="proposal-card">
      <header className="proposal-head">
        <span className="agent-chip">{p.agent}</span>
        <strong className="proposal-title">{p.title || "Inbox cleanup"}</strong>
        <ModelTag p={p} />
        <span className="spacer" />
        <span className="muted proposal-meta">
          {p.account.split("@")[0]} · {listDate(p.createdAt)}
        </span>
      </header>
      {p.rationale && <p className="proposal-why">{p.rationale}</p>}
      {groupItems(waiting).map((g) => {
        const onCount = g.items.filter((i) => i.included).length;
        const allOn = onCount === g.items.length;
        return (
          <div key={g.key} className="proposal-group">
            <div className="proposal-group-title">
              <span>{g.title}</span>
              <span className="proposal-group-count">
                {onCount}/{g.items.length}
              </span>
              {g.items.length > 1 && (
                <button
                  type="button"
                  className="proposal-group-toggle"
                  onClick={() => toggleGroup(g.items, !allOn)}
                  title={allOn ? "Turn off every item in this group" : "Turn on every item in this group"}
                >
                  {allOn ? "None" : "All"}
                </button>
              )}
            </div>
            {g.items.map((it) => (
              <ItemRow key={it.id} p={p} it={it} active={focused === it.id} onFocus={onFocus} onEdit={onEdit} onRemove={onRemove} replyFocus={replyFocus === it.id} />
            ))}
          </div>
        );
      })}
      <footer className="proposal-actions">
        <button className="btn primary" disabled={!approve.length} onClick={() => onApprove(p.id)} title="Approve the items that are on (⌘↵)">
          {approveLabel(p.items)} <kbd>⌘</kbd>
          <kbd>↵</kbd>
        </button>
        <button className="btn ghost" onClick={() => onDismiss(p.id)}>
          Turn down all
        </button>
        <span className="spacer" />
        <span className="muted proposal-foot">Replies go to Agent drafts. Nothing is sent.</span>
      </footer>
    </section>
  );
}

function ItemRow({
  p,
  it,
  active,
  onFocus,
  onEdit,
  onRemove,
  replyFocus,
}: {
  p: Proposal;
  it: ProposalItem;
  active: boolean;
  onFocus: Props["onFocus"];
  onEdit: Props["onEdit"];
  onRemove: Props["onRemove"];
  replyFocus: boolean;
}) {
  const [body, setBody] = useState(it.params.body || "");
  const [labelOpen, setLabelOpen] = useState(false);
  const [labelName, setLabelName] = useState(it.params.label || "");
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setBody(it.params.body || ""), [it.params.body]);
  useEffect(() => {
    if (replyFocus) box.current?.focus();
  }, [replyFocus]);
  const choose = (value: string) => {
    const c = CHOICES.find((x) => x.value === value);
    if (!c) return;
    if (c.edit.action === "label") {
      setLabelName(it.params.label || "");
      setLabelOpen(true);
      return;
    }
    setLabelOpen(false);
    onEdit(p.id, it.id, c.edit);
  };
  const saveLabel = () => {
    const name = labelName.trim();
    setLabelOpen(false);
    if (name) onEdit(p.id, it.id, { action: "label", label: name });
  };
  const changed = it.proposed && it.proposed.action !== it.action;
  return (
    <div
      data-item={it.id}
      className={["proposal-item", active ? "active" : "", it.included ? "" : "off", it.action === "reply" || labelOpen ? "has-reply" : ""].join(" ")}
      onClick={() => onFocus(it.id)}
      onMouseMove={() => !active && onFocus(it.id)}
    >
      <input
        type="checkbox"
        className="switch"
        checked={it.included}
        onClick={(e) => e.stopPropagation()}
        onChange={() => onEdit(p.id, it.id, { included: !it.included })}
        aria-label={it.included ? "On: runs when you approve" : "Off: won't run"}
        title={it.included ? "On (X)" : "Off (X)"}
      />
      <span className="who">{it.thread.from || "—"}</span>
      <span className="what">
        <span className="subj">{it.thread.subject || "(no subject)"}</span>
        <span className="proposal-reason">{it.reason}</span>
      </span>
      <label
        className={`proposal-pill a-${it.action}${changed ? " changed" : ""}`}
        title={changed ? `You changed this from ${actionText(it.proposed!)}` : "Change what happens"}
        onClick={(e) => e.stopPropagation()}
      >
        {actionText(it)}
        <span aria-hidden> ▾</span>
        <select value="" onChange={(e) => choose(e.target.value)} aria-label="Change action">
          <option value="" disabled>
            Change to…
          </option>
          {CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <button
        className="proposal-remove"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(p.id, it.id);
        }}
        title="Remove from this batch (#)"
        aria-label="Remove"
      >
        ×
      </button>
      {labelOpen && (
        <div className="proposal-label-edit" onClick={(e) => e.stopPropagation()}>
          <input
            autoFocus
            value={labelName}
            onChange={(e) => setLabelName(e.target.value)}
            placeholder="Label name (e.g. Receipts, VIP)"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") saveLabel();
              if (e.key === "Escape") setLabelOpen(false);
            }}
          />
          <button type="button" className="btn primary" onClick={saveLabel} disabled={!labelName.trim()}>
            Apply
          </button>
          <button type="button" className="btn ghost" onClick={() => setLabelOpen(false)}>
            Cancel
          </button>
        </div>
      )}
      {it.action === "reply" && (
        <div className="proposal-reply" onClick={(e) => e.stopPropagation()}>
          <div className="proposal-reply-head">
            <span>Drafted reply</span>
            <span className="muted">Saves to Agent drafts on approve · ⌘↵ approves batch</span>
          </div>
          <textarea
            ref={box}
            value={body}
            rows={Math.min(10, Math.max(3, body.split("\n").length + 1))}
            placeholder="Write the reply. Approving saves it to Agent drafts; it isn't sent."
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") (e.target as HTMLTextAreaElement).blur();
            }}
            onBlur={() => body !== (it.params.body || "") && onEdit(p.id, it.id, { body })}
          />
        </div>
      )}
    </div>
  );
}

// Right-hand thread preview while reviewing Agent proposals: fetches the conversation on demand
// so the owner can verify context before approving Done, Unsubscribe, or a drafted Reply.
export function ProposalPreview({
  item,
  onOpenThread,
}: {
  item: ProposalItem | undefined;
  onOpenThread?: (threadId: string) => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const threadId = item?.threadId || "";

  useEffect(() => {
    if (!threadId) {
      setThread(null);
      setErr("");
      return;
    }
    let alive = true;
    setLoading(true);
    setErr("");
    getThreadData(threadId, false)
      .then(({ thread }) => alive && setThread(thread))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : "Couldn't load thread."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [threadId]);

  if (!item) {
    return (
      <aside className="contact-panel proposal-preview">
        <p className="muted">Highlight or click any suggestion to preview the email conversation before approving.</p>
      </aside>
    );
  }

  const latest = thread?.id === threadId ? thread.messages.at(-1) : undefined;
  const doc = latest
    ? `<!doctype html><html><head><meta charset=utf-8><meta name=color-scheme content="light dark"><style>
      :root{color-scheme:light dark}
      body{margin:0;font:13.5px/1.55 -apple-system,BlinkMacSystemFont,sans-serif;color:#1d1d1f;background:transparent;word-break:break-word}
      @media (prefers-color-scheme: dark){body{color:#e8e6e1}}
      img{max-width:100%;height:auto}a{color:#004d2b}
      @media (prefers-color-scheme: dark){a{color:#5ec289}}
      blockquote{margin:8px 0;padding-left:10px;border-left:2px solid #d5d2ca;color:#6e6e73}
    </style></head><body>${latest.html || `<pre style="white-space:pre-wrap;font:inherit">${latest.text.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]!))}</pre>`}</body></html>`
    : "";

  return (
    <aside className="contact-panel proposal-preview">
      <div className="proposal-preview-head">
        <span className={`proposal-pill a-${item.action}`}>{actionText(item)}</span>
        <span className="spacer" />
        {onOpenThread && (
          <button className="btn ghost" onClick={() => onOpenThread(item.threadId)}>
            Open thread
          </button>
        )}
      </div>
      <div className="agent-preview-subj">{item.thread.subject || "(no subject)"}</div>
      <div className="agent-preview-meta">
        <div>
          <span className="muted">From </span>
          {item.thread.from || "—"}
        </div>
        {item.reason && (
          <div className="proposal-preview-why">
            <span className="muted">Why </span>
            {item.reason}
          </div>
        )}
      </div>
      {loading && <p className="muted">Loading conversation…</p>}
      {err && <p className="muted">{err}</p>}
      {!loading && !err && thread?.id === threadId && !latest && <p className="muted">No messages to preview.</p>}
      {!loading && !err && latest && (
        <>
          {thread && thread.messages.length > 1 && (
            <div className="muted proposal-preview-count">
              Latest of {thread.messages.length} messages · {listDate(latest.date)}
            </div>
          )}
          <iframe className="agent-preview-body" sandbox="" srcDoc={doc} title="Conversation preview" />
        </>
      )}
    </aside>
  );
}

function HistoryCard({ p }: { p: Proposal }) {
  const [open, setOpen] = useState(false);
  const count = (s: ProposalItem["status"][]) => p.items.filter((i) => s.includes(i.status)).length;
  const parts = [
    [count(["applied", "approved"]), "done"],
    [count(["dismissed"]), "turned down"],
    [count(["expired"]), "expired"],
    [count(["failed"]), "failed"],
    [count(["undone"]), "undone"],
  ]
    .filter(([n]) => n)
    .map(([n, w]) => `${n} ${w}`);
  return (
    <section className="proposal-card decided">
      <header className="proposal-head clickable" onClick={() => setOpen(!open)}>
        <span className="agent-chip">{p.agent}</span>
        <strong className="proposal-title">{p.title || "Inbox cleanup"}</strong>
        <ModelTag p={p} />
        <span className="spacer" />
        <span className="muted proposal-meta">
          {parts.join(" · ")} · {listDate(p.decidedAt || p.createdAt)} {open ? "▴" : "▾"}
        </span>
      </header>
      {open &&
        p.items.map((it) => (
          <div key={it.id} className="proposal-item decided">
            <span />
            <span className="who">{it.thread.from || "—"}</span>
            <span className="what">
              <span className="subj">{it.thread.subject || "(no subject)"}</span>
              <span className="proposal-reason">{it.reason}</span>
            </span>
            <span className={`proposal-pill a-${it.action}`}>{actionText(it)}</span>
            <span className={`proposal-status s-${it.status}`} title={it.decidedBy ? `${it.decidedBy}${it.decidedAt ? `, ${new Date(it.decidedAt).toLocaleString()}` : ""}` : undefined}>
              {STATUS[it.status]}
              {it.status === "failed" && it.result?.note ? `: ${it.result.note}` : ""}
            </span>
          </div>
        ))}
    </section>
  );
}
