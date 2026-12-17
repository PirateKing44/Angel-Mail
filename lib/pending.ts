import "server-only";
import { agentActor, audit, ownerActor } from "./auditlog.ts";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { mimeFor } from "./compose.ts";
import { loadFiles } from "./outfiles.ts";
import { performSend, type SendOutcome } from "./sendmail.ts";
import { deleteUploads } from "./uploads.ts";
import { CLAIM_CHAT_SQL, CLAIM_SCHEDULED_SQL, CLAIM_SQL, CLAIM_STATUS, DRAFT_CHECK_MS, PROMOTE_SQL, REVISE_SQL, SCHEDULE_ITEM_SQL, UNSCHEDULE_ITEM_SQL, agentName, goneVerdict, mailToSend, queueStatus, type HistoryEntry, type QueueItem, type QueueKind, type RowStatus } from "./queue.ts";
import { ownWordsOnly } from "./errors.ts";
import { reviewDiff, type ReviewDiff } from "./diff.ts";
import type { OutgoingMail } from "./types.ts";
import { pendingIn, pendingOut } from "./stored.ts";
import { log } from "./log.ts";
import { noteReplyOutcome } from "./skillhost.ts";

// The agent review queue (lib/queue.ts). Nothing here sends on its own: an email leaves only when
// the owner, signed in to Sterling Mail, presses Send on the item (decidePending), or when a token they
// marked can-send calls send_approved_email on a send request they approved in conversation.

export type Pending = {
  id: string;
  kind: QueueKind;
  account: string;
  mail: OutgoingMail;
  requestedBy: string;
  tokenId: string | null;
  draftId: string | null;
  threadId: string | null;
  note: string;
  status: RowStatus;
  result: (SendOutcome & { error?: string }) | { error: string } | { elsewhere: true } | { scheduled: { id: string; at: number } } | null;
  createdAt: number;
  decidedAt: number | null;
  version: number;
  finalMail: OutgoingMail | null; // what the owner sent, their edits included
  diff: ReviewDiff | null;
  history: HistoryEntry[]; // earlier versions, oldest first
};

type Row = {
  id: string;
  kind: QueueKind | null;
  account_email: string;
  payload: OutgoingMail | string;
  requested_by: string;
  token_id: string | null;
  gmail_draft_id: string | null;
  thread_id: string | null;
  note: string | null;
  status: RowStatus;
  result: Pending["result"] | string | null;
  created_at: string | Date;
  decided_at: string | Date | null;
  checked_at: string | Date | null;
  version: number | null;
  final_payload: OutgoingMail | string | null;
  review_diff: ReviewDiff | string | null;
  history: HistoryEntry[] | string | null;
};

// The email, the owner's edits, earlier versions and their note are stored encrypted (lib/stored.ts);
// rows from before read as they are.
const toPending = (r: Row): Pending => {
  const o = pendingOut<OutgoingMail, ReviewDiff, HistoryEntry>(r);
  return {
    id: r.id,
    kind: r.kind || "send_request",
    account: r.account_email,
    mail: o.mail,
    requestedBy: r.requested_by,
    tokenId: r.token_id,
    draftId: r.gmail_draft_id,
    threadId: r.thread_id,
    note: o.note,
    status: r.status,
    result: (typeof r.result === "string" ? JSON.parse(r.result) : r.result) as Pending["result"],
    createdAt: new Date(r.created_at).getTime(),
    decidedAt: r.decided_at ? new Date(r.decided_at).getTime() : null,
    version: r.version || 1,
    finalMail: o.finalMail,
    diff: o.diff,
    history: o.history,
  };
};

// What the web queue and the iPhone app get.
export function toItem(p: Pending): QueueItem {
  return {
    id: p.id,
    kind: p.kind,
    status: queueStatus(p.status),
    account: p.account,
    agent: agentName(p.requestedBy),
    requestedBy: p.requestedBy,
    draftId: p.draftId,
    threadId: p.threadId,
    mail: p.mail,
    note: p.note,
    version: p.version,
    revisedAfter: p.history.length ? p.history[p.history.length - 1].note : null,
    diff: p.diff,
    result: p.result as QueueItem["result"],
    createdAt: p.createdAt,
    decidedAt: p.decidedAt,
  };
}

const uploadKeys = (m: OutgoingMail) => (m.attachments || []).flatMap((f) => (f.source.kind === "upload" ? [f.source.key] : []));

export type NewItem = { kind: QueueKind; tokenId?: string | null; draftId?: string | null; threadId?: string | null };

export async function createPending(owner: string, account: string, mail: OutgoingMail, requestedBy: string, item: NewItem = { kind: "send_request" }): Promise<string> {
  const id = randomBytes(9).toString("base64url");
  await q(
    `insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, token_id, gmail_draft_id, thread_id, checked_at)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, now())`,
    [id, owner, account, pendingIn.mail(mail), requestedBy, item.kind, item.tokenId || null, item.draftId || null, item.threadId || null],
  );
  return id;
}

// request_send on a draft that is already in the queue: the same item becomes a send request (no
// second row). Its frozen email is the one just read from the draft, and the chat window starts now.
// Only the agent whose item it is.
export async function promoteToSend(owner: string, id: string, mail: OutgoingMail, tokenId: string): Promise<Pending | null> {
  const rows = await q<Row>(PROMOTE_SQL, [owner, id, pendingIn.mail(mail), tokenId]);
  return rows[0] ? toPending(rows[0]) : null;
}

export async function getPending(owner: string, id: string): Promise<Pending | null> {
  const rows = await q<Row>("select * from pending_sends where owner_email = $1 and id = $2", [owner, id]);
  return rows[0] ? toPending(rows[0]) : null;
}

export async function listPending(owner: string, onlyOpen = true): Promise<Pending[]> {
  const rows = await q<Row>(
    `select * from pending_sends where owner_email = $1 ${onlyOpen ? "and status = 'pending'" : ""} order by created_at desc limit 50`,
    [owner],
  );
  return rows.map(toPending);
}

// How many agent drafts wait for the owner: the badge's number, one count instead of the whole queue
// (the queue's rows carry every version of every draft, so listing it on a timer drained the database).
export async function waitingCount(owner: string): Promise<number> {
  const [r] = await q<{ n: number }>("select count(*)::int as n from pending_sends where owner_email = $1 and status = 'pending'", [owner]);
  return r?.n || 0;
}

// The queue as the owner sees it: everything waiting, newest first, then recent history. `tokenId`
// limits it to one agent's items (list_my_drafts).
export async function listQueue(owner: string, opts: { tokenId?: string; limit?: number } = {}): Promise<Pending[]> {
  const limit = Math.max(1, Math.min(200, opts.limit || 60));
  const read = () =>
    q<Row>(
      `select * from pending_sends where owner_email = $1 ${opts.tokenId ? "and token_id = $3" : ""}
       order by (status = 'pending') desc, coalesce(decided_at, created_at) desc limit $2`,
      opts.tokenId ? [owner, limit, opts.tokenId] : [owner, limit],
    );
  const rows = await read();
  const changed = await refreshGone(owner, rows).catch((e) => (log.error("queue check", e), 0));
  return (changed ? await read() : rows).map(toPending);
}

// Waiting items whose Gmail draft was sent or deleted in Gmail or another app. Checked at
// most every DRAFT_CHECK_MS per item, a few at a time, so listing stays cheap. Returns how many changed.
async function refreshGone(owner: string, rows: Row[], force = false): Promise<number> {
  const due = rows
    .filter((r) => r.status === "pending" && r.gmail_draft_id && (force || !r.checked_at || Date.now() - new Date(r.checked_at).getTime() > DRAFT_CHECK_MS))
    .slice(0, 6);
  let changed = 0;
  for (const r of due) {
    const box = await mailboxFor(owner, r.account_email).catch(() => null);
    if (!box) continue;
    const gone = await box.getDraft(r.gmail_draft_id!).then(
      () => false,
      (e) => e instanceof HttpError && (e.status === 404 || e.status === 400),
    );
    if (!gone) {
      await q("update pending_sends set checked_at = now() where id = $1", [r.id]);
      continue;
    }
    const p = toPending(r);
    const verdict = await goneStatus(box, p);
    const done = await q(
      `update pending_sends set status = $3, decided_at = now(), checked_at = now(), result = $4::jsonb
       where owner_email = $1 and id = $2 and status = 'pending' returning id`,
      [owner, r.id, verdict, JSON.stringify({ elsewhere: true })],
    );
    if (done[0]) {
      changed++;
      await deleteUploads(owner, uploadKeys(p.mail));
    }
  }
  return changed;
}

// An item whose Gmail draft is gone: sent if this inbox sent something in its conversation since, else discarded.
async function goneStatus(box: MailProvider, p: Pending): Promise<"sent" | "discarded"> {
  const meta = p.threadId ? await box.threadMeta(p.threadId).catch(() => null) : null;
  return goneVerdict(p.createdAt, p.mail.subject, meta?.messages || []);
}

// Checks one item's Gmail draft now (opening it found the draft missing). Returns it as it is after.
export async function recheck(owner: string, id: string): Promise<Pending | null> {
  const rows = await q<Row>("select * from pending_sends where owner_email = $1 and id = $2", [owner, id]);
  if (rows[0]) await refreshGone(owner, rows, true);
  return getPending(owner, id);
}

// The queue items behind these Gmail drafts, for the agent chip in Drafts (and Scheduled: one the owner
// set to send later opens with its review banner again).
export async function itemsForDrafts(owner: string, account: string, draftIds: string[]): Promise<Record<string, { id: string; agent: string; kind: QueueKind; tokenId: string | null }>> {
  if (!draftIds.length) return {};
  const rows = await q<{ id: string; gmail_draft_id: string; requested_by: string; kind: QueueKind; token_id: string | null }>(
    `select id, gmail_draft_id, requested_by, kind, token_id from pending_sends
     where owner_email = $1 and account_email = $2 and gmail_draft_id = any($3::text[]) and status in ('pending', 'returned', 'scheduled')`,
    [owner, account, draftIds],
  );
  return Object.fromEntries(rows.map((r) => [r.gmail_draft_id, { id: r.id, agent: agentName(r.requested_by), kind: r.kind, tokenId: r.token_id }]));
}

// A waiting item from before the queue (no Gmail draft yet) gets one, so it opens in the composer
// like every other. Files that waited in upload storage are copied into the draft and kept until
// the owner decides, because the frozen request still names them.
export async function ensureDraft(owner: string, id: string): Promise<Pending> {
  const p = await getPending(owner, id);
  if (!p) throw new HttpError(404, "No such item");
  if (p.draftId || p.status !== "pending") return p;
  const box = await mailboxFor(owner, p.account);
  const loaded = await loadFiles(box, owner, p.mail);
  const saved = await box.saveDraft(mimeFor(await box.me(), loaded.mail, { files: loaded.files }), p.mail.threadId);
  const threadId = saved.threadId || p.mail.threadId || null;
  await q("update pending_sends set gmail_draft_id = $3, thread_id = coalesce(thread_id, $4), checked_at = now() where owner_email = $1 and id = $2", [owner, id, saved.draftId, threadId]);
  return { ...p, draftId: saved.draftId, threadId };
}

// How long after request_send an agent may still send a request the owner approved in conversation.
export const CHAT_WINDOW_MS = 2 * 60 * 60 * 1000;

// The owner's decision on an item. The status flip is the single conditional update in lib/queue.ts
// CLAIM_SQL, so nothing can be sent twice. `via`: "page" when the owner pressed it in Sterling Mail,
// "chat" when an agent with send permission sent a request they approved in conversation (send only).
// `edited`: what the owner sends from the composer, their edits included; without it the frozen email goes.
// "reject" is the old Don't send and means discard.
export async function decidePending(
  owner: string,
  id: string,
  decision: "send" | "reject" | "return" | "discard",
  via: "page" | "chat" = "page",
  // `by`: the agent connection sending for the owner ("chat"), and the version the owner approved.
  opts: { edited?: OutgoingMail; note?: string; by?: { tokenId: string; label: string; version: number } } = {},
): Promise<Pending> {
  const d = decision === "reject" ? "discard" : decision;
  if (via === "chat" && (d !== "send" || opts.edited)) throw new HttpError(400, "An agent can only send the frozen request");
  if (via === "chat" && !opts.by) throw new HttpError(400, "An agent's send names the agent and the version approved");
  const claimed = opts.by ? await q<Row>(CLAIM_CHAT_SQL, [owner, id, String(CHAT_WINDOW_MS), opts.by.version]) : await q<Row>(CLAIM_SQL, [owner, id, CLAIM_STATUS[d], via, String(CHAT_WINDOW_MS), d === "return" ? pendingIn.note(opts.note ?? "") : null]);
  if (!claimed[0]) {
    const current = await getPending(owner, id);
    if (!current) throw new HttpError(404, "No such request");
    return current;
  }
  const p = toPending(claimed[0]);
  const box = () => mailboxFor(owner, p.account);
  // The audit log (lib/audit.ts): the owner decided on the page, or the agent sent what the owner
  // approved in conversation: the agent that sent it, whichever agent wrote it (C10).
  const actor = opts.by ? agentActor(opts.by.tokenId, opts.by.label) : ownerActor();
  await audit({ owner, actor, action: `review.${d}`, inbox: p.account, target: id, details: { kind: p.kind, via, version: p.version, edited: !!opts.edited } });
  if (d === "return") {
    // The Gmail draft stays (the owner can still find it, and the agent revises it). Files kept for the
    // frozen request are not needed: the draft holds its own.
    await deleteUploads(owner, uploadKeys(p.mail));
    return p;
  }
  if (d === "discard") {
    if (p.draftId) await (await box()).deleteDraft(p.draftId).catch(() => undefined);
    await deleteUploads(owner, uploadKeys(p.mail));
    await noteReplyOutcome(id);
    return p;
  }
  const sending = mailToSend(p.mail, opts.edited, p.draftId);
  try {
    const mb = await box();
    const out = await performSend(mb, sending, owner, { actor, via, review: id });
    return await recordSent(owner, p, mb, sending, out);
  } catch (e) {
    return failItem(p, e);
  }
}

// After an item's email went (Send now, or its scheduled time): the outcome, what the owner changed
// (for the agent's get_draft_review and for learning their style in get_writing_feedback), and clean-up.
async function recordSent(owner: string, p: Pending, mb: MailProvider, sending: OutgoingMail, out: SendOutcome): Promise<Pending> {
  const status = out.delivered.length ? "sent" : "failed";
  const diff = out.delivered.length ? reviewDiff(p.mail, sending) : null;
  await q("update pending_sends set status = $2, result = $3::jsonb, final_payload = $4::jsonb, review_diff = $5::jsonb where id = $1", [
    p.id,
    status,
    JSON.stringify(out),
    pendingIn.mail({ ...sending, signatureHtml: undefined }),
    pendingIn.json(diff),
  ]);
  // A reply an auto-triage batch wrote: its run learns whether it was sent as is or edited.
  await noteReplyOutcome(p.id, !!diff?.edited);
  if (out.delivered.length) {
    // The item's own draft, if the owner sent from a different one, and files only the request kept.
    if (p.draftId && sending.draftId !== p.draftId) await mb.deleteDraft(p.draftId).catch(() => undefined);
    const used = new Set(uploadKeys(sending));
    await deleteUploads(owner, uploadKeys(p.mail).filter((k) => !used.has(k)));
  }
  return { ...p, status, result: out, finalMail: sending, diff };
}

async function failItem(p: Pending, e: unknown): Promise<Pending> {
  const error = ownWordsOnly(e);
  log.warn("review send failed", { id: p.id, error: e instanceof Error ? e.message : String(e) });
  await q("update pending_sends set status = 'failed', result = $2::jsonb where id = $1", [p.id, JSON.stringify({ error })]);
  return { ...p, status: "failed", result: { error } };
}

// ---------- Send later on an agent's draft (UI.14; lib/scheduledsends.ts runs the schedule) ----------

// The owner scheduled the item from the composer: it leaves "waiting" as scheduled, remembering which
// scheduled email holds it. Null when it was decided meanwhile (sent, sent back, discarded, revised away).
export async function scheduleItem(owner: string, id: string, scheduled: { id: string; at: number }, draftId: string | null): Promise<Pending | null> {
  const [row] = await q<Row>(SCHEDULE_ITEM_SQL, [owner, id, JSON.stringify({ scheduled }), draftId]);
  if (!row) return null;
  const p = toPending(row);
  await audit({ owner, actor: ownerActor(), action: "review.schedule", inbox: p.account, target: id, details: { kind: p.kind, version: p.version } });
  return p;
}

// Off the schedule again (Don't schedule, Undo, opened to edit): it waits in Agent drafts as before.
export async function unscheduleItem(owner: string, id: string): Promise<Pending | null> {
  const [row] = await q<Row>(UNSCHEDULE_ITEM_SQL, [owner, id]);
  return row ? toPending(row) : null;
}

// Its time came: the item is claimed (scheduled → sending, once) before anything goes. Null when it
// isn't scheduled any more, and then nothing may be sent for it.
export async function claimScheduledItem(owner: string, id: string): Promise<Pending | null> {
  const [row] = await q<Row>(CLAIM_SCHEDULED_SQL, [owner, id]);
  return row ? toPending(row) : null;
}

// How the scheduled send of a claimed item ended: sent (the owner's version, with what they changed),
// failed with the reason, or its draft was gone (handled in Gmail meanwhile: the same verdict as the queue's).
export async function settleScheduledItem(
  owner: string,
  p: Pending,
  end: { box: MailProvider; sent: OutgoingMail; out: SendOutcome } | { error: unknown } | { box: MailProvider; gone: true },
): Promise<Pending> {
  if ("sent" in end) return recordSent(owner, p, end.box, end.sent, end.out);
  if ("error" in end) return failItem(p, end.error);
  const status = await goneStatus(end.box, p);
  await q("update pending_sends set status = $2, result = $3::jsonb, checked_at = now() where id = $1", [p.id, status, JSON.stringify({ elsewhere: true })]);
  if (status === "discarded") await noteReplyOutcome(p.id);
  await deleteUploads(owner, uploadKeys(p.mail));
  return { ...p, status, result: { elsewhere: true } };
}

// A scheduled send that never finished (lib/sendlater.ts STUCK_SQL): the item is failed with the same
// note, never sent again by itself.
export async function failStuckItem(owner: string, id: string, note: string): Promise<void> {
  await q("update pending_sends set status = 'failed', result = $3::jsonb where owner_email = $1 and id = $2 and status in ('sending', 'scheduled')", [owner, id, JSON.stringify({ error: note })]);
}

// revise_draft, after the agent's new Gmail draft is saved: the same item, next version, waiting
// again. Null when it isn't this token's open item any more (the owner decided it meanwhile).
export async function applyRevision(owner: string, tokenId: string, before: Pending, mail: OutgoingMail, threadId: string | null): Promise<Pending | null> {
  const entry: HistoryEntry = { version: before.version, mail: before.mail, status: queueStatus(before.status), note: before.note, at: Date.now() };
  const rows = await q<Row>(REVISE_SQL, [owner, before.id, tokenId, pendingIn.mail(mail), pendingIn.history([entry]), threadId]);
  if (!rows[0]) return null;
  // Files the old frozen request kept are replaced by the new version's.
  const kept = new Set(uploadKeys(mail));
  await deleteUploads(owner, uploadKeys(before.mail).filter((k) => !kept.has(k)));
  return toPending(rows[0]);
}

// The calling agent's items among `ids` (wait_for_review); others' items are left out.
export async function itemsOf(owner: string, tokenId: string, ids: string[]): Promise<Pending[]> {
  if (!ids.length) return [];
  const rows = await q<Row>("select * from pending_sends where owner_email = $1 and token_id = $2 and id = any($3::text[])", [owner, tokenId, ids]);
  return rows.map(toPending);
}

// The owner's recent decisions in one inbox, newest first, across agents: what they changed before sending
// and the notes they sent back. Agents read it to learn their tone (no AI on the server).
export async function recentDecisions(owner: string, account: string, limit = 50): Promise<Pending[]> {
  const rows = await q<Row>(
    `select * from pending_sends where owner_email = $1 and account_email = $2 and status in ('sent', 'returned') and coalesce(approved_via, 'page') = 'page'
     order by decided_at desc nulls last limit $3`,
    [owner, account, Math.max(1, Math.min(50, limit))],
  );
  return rows.map(toPending);
}
