// The agent review queue (docs/REFERENCE.md "Claude, Codex and other agents"): everything an agent writes for
// the owner through Sterling Mail is one row in `pending_sends`, whether it is a draft for their touch or a
// request to send. Pure and shared with the client: statuses, names, the claim SQL and the checks
// around it. lib/pending.ts runs it against the database.

import type { OutgoingMail } from "./types.ts";
import type { ReviewDiff } from "./diff.ts";

// Rows keep the status names the table had before the queue: "pending" is waiting for the owner and
// "rejected" is an old Don't send (shown as discarded). Nothing renames rows already stored.
// "scheduled": the owner set it to send later (UI.14 on an agent's draft); it goes out at that time
// through the scheduled send, and goes back to waiting if they take it off the schedule.
export type RowStatus = "pending" | "sending" | "sent" | "rejected" | "failed" | "returned" | "discarded" | "superseded" | "scheduled";
export type QueueStatus = "waiting" | "sending" | "sent" | "failed" | "returned" | "discarded" | "superseded" | "scheduled";
export type QueueKind = "draft" | "send_request";
export type Decision = "send" | "return" | "discard";

export function queueStatus(s: RowStatus): QueueStatus {
  return s === "pending" ? "waiting" : s === "rejected" ? "discarded" : s;
}

// The columns the queue added to pending_sends (applied after the table exists).
// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const QUEUE_COLUMNS = `
alter table pending_sends add column if not exists kind text not null default 'send_request';
alter table pending_sends add column if not exists token_id text;
alter table pending_sends add column if not exists gmail_draft_id text;
alter table pending_sends add column if not exists thread_id text;
alter table pending_sends add column if not exists note text not null default '';
alter table pending_sends add column if not exists checked_at timestamptz;
create index if not exists pending_sends_draft on pending_sends (owner_email, gmail_draft_id);
alter table pending_sends add column if not exists version integer not null default 1;
alter table pending_sends add column if not exists final_payload jsonb;
alter table pending_sends add column if not exists review_diff jsonb;
alter table pending_sends add column if not exists history jsonb not null default '[]';
create index if not exists pending_sends_token on pending_sends (token_id, created_at);
`;

// The only way an item leaves "waiting". One conditional update: a double click, two open tabs, the
// phone and the Mac at once, or an agent's send_approved_email racing the owner's press all reach this,
// and only the first gets a row back. The owner ("page") may still send or discard one they sent back.
// "chat" (send_approved_email) needs a waiting send request younger than the chat window ($5 ms).
export const CLAIM_SQL = `update pending_sends set status = $3, decided_at = now(), approved_via = $4, note = coalesce($6, note)
  where owner_email = $1 and id = $2
    and (status = 'pending' or ($4 = 'page' and status = 'returned' and $3 <> 'returned'))
    and ($4 <> 'chat' or (kind = 'send_request' and created_at > now() - ($5::text || ' milliseconds')::interval))
  returning *`;

// The status a decision moves an item to while it runs; "send" finishes as sent or failed.
export const CLAIM_STATUS: Record<Decision, RowStatus> = { send: "sending", return: "returned", discard: "discarded" };

// Send later on an agent's draft (the owner's session only): the item leaves "waiting" as scheduled, in
// one conditional update like CLAIM_SQL, so an agent's send_approved_email or revise_draft and the
// owner's other tab can't take it too. One already scheduled may be scheduled again (a new time; the
// older scheduled_sends row is cancelled by lib/sendlater.ts REPLACE_SQL). $3: result json
// { scheduled: { id, at } }, $4: the Gmail draft that now holds it.
export const SCHEDULE_ITEM_SQL = `update pending_sends set status = 'scheduled', decided_at = now(), approved_via = 'page', result = $3::jsonb,
    gmail_draft_id = coalesce($4, gmail_draft_id)
  where owner_email = $1 and id = $2 and status in ('pending', 'returned', 'scheduled')
  returning *`;

// Taken off the schedule (Don't schedule, Undo, or opened to edit): it waits for the owner again.
export const UNSCHEDULE_ITEM_SQL = `update pending_sends set status = 'pending', decided_at = null, approved_via = null, result = null
  where owner_email = $1 and id = $2 and status = 'scheduled'
  returning *`;

// Its time came (lib/scheduledsends.ts): scheduled → sending, once, before anything goes out.
export const CLAIM_SCHEDULED_SQL = `update pending_sends set status = 'sending' where owner_email = $1 and id = $2 and status = 'scheduled' returning *`;

// send_approved_email: like CLAIM_SQL for "chat", and only for the version the owner was shown (C10): a
// request rewritten between their yes and the send is not sent. $3 the chat window in ms, $4 the version.
export const CLAIM_CHAT_SQL = `update pending_sends set status = 'sending', decided_at = now(), approved_via = 'chat'
  where owner_email = $1 and id = $2 and status = 'pending' and kind = 'send_request'
    and created_at > now() - ($3::text || ' milliseconds')::interval and version = $4::int
  returning *`;

// request_send on a draft already in the queue: the agent's own item becomes a send request with what
// the draft says now, as the next version (a yes to the one before doesn't cover it). Only its own:
// $1 owner, $2 id, $3 the new payload, $4 the token.
export const PROMOTE_SQL = `update pending_sends set kind = 'send_request', payload = $3::jsonb, status = 'pending', note = '', version = version + 1, created_at = now(), decided_at = null
  where owner_email = $1 and id = $2 and token_id = $4 and status in ('pending', 'returned') returning *`;

// What an agent may do with a Gmail draft (C9). "own": its queue item, which it may revise and ask to
// send. "other": another agent's, hands off. "owner": no agent's, so the owner's; it may be read and
// copied, never changed.
export type DraftAccess = "own" | "other" | "owner";
export function draftAccess(item: { tokenId: string | null } | undefined, tokenId: string): DraftAccess {
  if (!item) return "owner";
  return item.tokenId === tokenId ? "own" : "other";
}

// revise_draft: the agent's new version replaces the old one in the same item, only while it is its
// own and still open (waiting, or sent back). The old version goes into history with the owner's note;
// the item waits again, as version + 1, and the chat window restarts with the new preview.
// $1 owner, $2 id, $3 token id, $4 new payload, $5 history entry (json array of one), $6 thread id.
export const REVISE_SQL = `update pending_sends set payload = $4::jsonb, version = version + 1, status = 'pending', note = '',
    history = history || $5::jsonb, created_at = now(), decided_at = null, checked_at = now(), thread_id = coalesce($6, thread_id)
  where owner_email = $1 and id = $2 and token_id = $3 and status in ('pending', 'returned')
  returning *`;

// One earlier version of an item, kept when the agent revised it.
export type HistoryEntry = { version: number; mail: OutgoingMail; status: QueueStatus; note: string; at: number };

// wait_for_review: reads the items until one of them is no longer waiting, or the time is up. `read`
// returns each item's current status; `sleep` is injectable so the loop can be tested without waiting.
export async function waitForDecision<T extends { status: string }>(
  read: () => Promise<T[]>,
  opts: { timeoutMs: number; intervalMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<{ items: T[]; decided: boolean }> {
  const now = opts.now || Date.now;
  const sleep = opts.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const end = now() + Math.max(0, opts.timeoutMs);
  for (;;) {
    const items = await read();
    if (!items.length || items.some((i) => i.status !== "pending" && i.status !== "waiting")) return { items, decided: items.length > 0 };
    const left = end - now();
    if (left <= 0) return { items, decided: false };
    await sleep(Math.min(opts.intervalMs ?? 1500, left));
  }
}

// The longest a wait_for_review call may hold the request (Vercel function limit is set above it).
export const MAX_WAIT_MS = 50_000;

// The owner's note when they send a draft back: what the agent should change. Kept short.
export function cleanNote(v: unknown): string {
  return String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 2000);
}

// The chip on a row: the agent behind a token label, short. "Codex email management" → "Codex".
const KNOWN: [RegExp, string][] = [
  [/^auto triage\b/i, "Auto triage"], // scheduled passes (lib/autorun.ts); the model is shown beside it
  [/\bcodex\b/i, "Codex"],
  [/\bclaude\b/i, "Claude"],
  [/\bhermes\b/i, "Hermes"],
  [/\bgrok\b/i, "Grok"],
  [/\bchatgpt\b|\bopenai\b/i, "ChatGPT"],
  [/\bcursor\b/i, "Cursor"],
];
export function agentName(label: string): string {
  const l = (label || "").trim();
  for (const [re, name] of KNOWN) if (re.test(l)) return name;
  if (!l || l === "demo") return l === "demo" ? "Demo agent" : "Agent";
  return l.length > 18 ? `${l.slice(0, 17)}…` : l;
}

// Old approval links (`/approve?id=…`, handed out by agents before the queue) land on the item.
export function approveRedirect(id: string | null | undefined): string {
  const clean = (id || "").trim();
  return /^[A-Za-z0-9_-]{6,40}$/.test(clean) ? `/?review=${encodeURIComponent(clean)}` : "/?view=agent";
}

// A waiting item whose Gmail draft is gone was handled outside Sterling Mail (Gmail, another mail app, the
// phone's Mail app): sent if this inbox sent something in that conversation after the item was made,
// else discarded. `messages` is the conversation as it is now (empty when it no longer exists).
export function goneVerdict(createdAt: number, subject: string, messages: { date: number; fromMe: boolean; subject?: string }[]): "sent" | "discarded" {
  const norm = (s: string) => s.replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, "").trim().toLowerCase();
  const want = norm(subject);
  const sent = messages.some((m) => m.fromMe && m.date >= createdAt - 60_000 && (m.subject === undefined || !want || norm(m.subject) === want));
  return sent ? "sent" : "discarded";
}

// What a Send on an item delivers: the owner's edited email from the composer when there is one (sent
// through the item's own Gmail draft unless they saved it as another), else the frozen request.
export function mailToSend(frozen: OutgoingMail, edited: OutgoingMail | undefined, itemDraftId: string | null): OutgoingMail {
  return edited ? { ...edited, draftId: edited.draftId || itemDraftId || undefined } : frozen;
}

// How often a waiting item's Gmail draft is checked when the queue is listed.
export const DRAFT_CHECK_MS = 2 * 60 * 1000;

// One line of a row: the first words of the email.
export function firstLine(html: string): string {
  return html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, " ")
    .replace(/<[^<>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

// What the client gets for one queue item (the web queue, the native list, /api/pending).
export type QueueItem = {
  id: string;
  kind: QueueKind;
  status: QueueStatus;
  account: string;
  agent: string; // short name for the chip
  requestedBy: string; // the token's label as written
  draftId: string | null; // the Gmail draft holding it while it waits
  threadId: string | null;
  mail: OutgoingMail; // as the agent handed it over (frozen for a send request)
  note: string; // the owner's note when they sent it back
  version: number; // 1, then +1 each time the agent revised it
  revisedAfter: string | null; // the owner's note the latest revision answers ("" when there was none)
  diff: ReviewDiff | null; // sent: what the owner changed before sending
  result: { delivered?: string[]; failed?: { rcpt: string; error: string }[]; error?: string; elsewhere?: boolean; scheduled?: { id: string; at: number } } | null;
  createdAt: number;
  decidedAt: number | null;
};
