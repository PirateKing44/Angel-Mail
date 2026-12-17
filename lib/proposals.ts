import "server-only";
import { agentActor, audit, ownerActor } from "./auditlog.ts";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { cancelReminder, getSettings, remindThread } from "./reminders.ts";
import { createUnsubscribe } from "./unsubscribe.ts";
import { agentName } from "./queue.ts";
import { decidePending } from "./pending.ts";
import { saveReplyDraft } from "./replydraft.ts";
import { parseWhen } from "./remind.ts";
import { logActions } from "./learning.ts";
import type { LoggedAction } from "./habits.ts";
import type { ThreadAction } from "./types.ts";
import { itemIn, itemOut } from "./stored.ts";
import {
  DECIDE_ITEMS_SQL,
  EDIT_ITEM_SQL,
  EXPIRE_DAYS,
  EXPIRE_ITEMS_SQL,
  HISTORY_DAYS,
  PURGE_SQL,
  UNDO_ITEMS_SQL,
  allowedWithoutAsking,
  editItem,
  proposalStatus,
  splitApprove,
  undoOf,
  type ItemEdit,
  type ItemParams,
  type Permission,
  type Proposal,
  type ProposalAction,
  type ProposalItem,
  type ThreadSnap,
} from "./propose.ts";
import { log } from "./log.ts";
import { noteProposalOutcome } from "./skillhost.ts";

// Agent proposals (lib/propose.ts): stored per item, decided by the owner in Agent proposals, applied
// with the same calls their own keys make. Proposals never send mail.

type PRow = {
  id: string;
  account_email: string;
  token_id: string | null;
  agent_label: string;
  title: string;
  rationale: string;
  status: Proposal["status"];
  created_at: string | Date;
  decided_at: string | Date | null;
  source: Proposal["source"] | null;
  model: string | null;
};
type IRow = {
  id: string;
  proposal_id: string;
  position: number;
  thread_id: string;
  action: ProposalAction;
  params: ItemParams | string;
  reason: string;
  thread: ThreadSnap | string;
  status: ProposalItem["status"];
  result: ProposalItem["result"] | string | null;
  decided_by: string | null;
  decided_at: string | Date | null;
  included: boolean | null;
  proposed: ProposalItem["proposed"] | string | null;
};

const json = <T,>(v: T | string | null): T | null => (v === null ? null : typeof v === "string" ? (JSON.parse(v) as T) : v);
const ms = (d: string | Date | null) => (d ? new Date(d).getTime() : null);
// params (a reply's text), the thread snapshot and the agent's original are stored encrypted
// (lib/stored.ts); rows from before read as they are.
const toItem = (r: IRow): ProposalItem => {
  const o = itemOut<ItemParams, ThreadSnap, NonNullable<ProposalItem["proposed"]>>(r);
  return {
    id: r.id,
    threadId: r.thread_id,
    action: r.action,
    params: o.params || {},
    reason: r.reason,
    thread: o.thread || { from: "", subject: "", snippet: "" },
    status: r.status,
    result: json(r.result),
    decidedBy: r.decided_by,
    decidedAt: ms(r.decided_at),
    included: r.included !== false,
    proposed: o.proposed,
  };
};
const toProposal = (p: PRow, items: IRow[]): Proposal => ({
  id: p.id,
  account: p.account_email,
  agent: agentName(p.agent_label),
  requestedBy: p.agent_label,
  tokenId: p.token_id,
  title: p.title,
  rationale: p.rationale,
  status: p.status,
  createdAt: ms(p.created_at)!,
  decidedAt: ms(p.decided_at),
  source: p.source === "auto" ? "auto" : "agent",
  model: p.model || null,
  items: items.filter((i) => i.proposal_id === p.id).sort((a, b) => a.position - b.position).map(toItem),
});

export type NewProposalItem = { threadId: string; action: ProposalAction; params: ItemParams; reason: string };

// Stores a batch. Each item carries a snapshot of its conversation (sender, subject, first line) so the
// card reads right even after the mail moves.
export async function createProposal(
  owner: string,
  box: MailProvider,
  agent: { tokenId: string | null; label: string },
  input: { title: string; rationale: string; items: NewProposalItem[]; source?: Proposal["source"]; model?: string | null },
): Promise<Proposal> {
  const account = (await box.me()).email;
  const rows = await box.summaries([...new Set(input.items.map((i) => i.threadId))]);
  const byId = new Map(rows.map((t) => [t.id, t]));
  const missing = input.items.filter((i) => !byId.has(i.threadId)).map((i) => i.threadId);
  if (missing.length) throw new HttpError(404, `Not in ${account}: ${[...new Set(missing)].join(", ")}`);
  const id = randomBytes(9).toString("base64url");
  await q("insert into agent_proposals (id, owner_email, account_email, token_id, agent_label, title, rationale, source, model) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
    id,
    owner,
    account,
    agent.tokenId,
    agent.label,
    input.title.slice(0, 200),
    input.rationale.slice(0, 2000),
    input.source || "agent",
    input.model || null,
  ]);
  let n = 0;
  for (const it of input.items) {
    const t = byId.get(it.threadId)!;
    const sender = t.participants.find((p) => p.name !== "me");
    const from = sender ? sender.name || sender.email : t.participants[0]?.email || "";
    await q("insert into agent_proposal_items (id, proposal_id, position, thread_id, action, params, reason, thread) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb)", [
      randomBytes(8).toString("base64url"),
      id,
      n++,
      it.threadId,
      it.action,
      itemIn.json(it.params),
      it.reason,
      itemIn.json({ from, fromEmail: sender?.email || "", subject: t.subject, snippet: t.snippet.slice(0, 200) }),
    ]);
  }
  // The audit log: an agent's batch, or auto triage's (the system, naming the model).
  await audit({
    owner,
    actor: agent.tokenId ? agentActor(agent.tokenId, agent.label) : { kind: "system", id: "autotriage", label: agent.label },
    action: "proposal.create",
    inbox: account,
    target: id,
    details: { items: input.items.length, source: input.source || "agent" },
  });
  return (await getProposal(owner, id))!;
}

export async function getProposal(owner: string, id: string): Promise<Proposal | null> {
  const p = await q<PRow>("select * from agent_proposals where owner_email = $1 and id = $2", [owner, id]);
  if (!p[0]) return null;
  const items = await q<IRow>("select * from agent_proposal_items where proposal_id = $1", [id]);
  return toProposal(p[0], items);
}

// Agent proposals lists only open batches (newest first); History the decided and expired ones of the
// last HISTORY_DAYS. `tokenId` limits it to one agent's (get_proposal checks its own).
export async function listProposals(owner: string, opts: { tokenId?: string; limit?: number; history?: boolean; account?: string } = {}): Promise<Proposal[]> {
  await housekeeping(owner);
  const params: unknown[] = [owner, opts.limit || 30];
  const where = [opts.history ? "status <> 'open'" : "status = 'open'"];
  if (opts.tokenId) where.push(`token_id = $${params.push(opts.tokenId)}`);
  if (opts.account) where.push(`account_email = $${params.push(opts.account)}`);
  const ps = await q<PRow>(
    `select * from agent_proposals where owner_email = $1 and ${where.join(" and ")}
     order by ${opts.history ? "coalesce(decided_at, created_at)" : "created_at"} desc limit $2`,
    params,
  );
  if (!ps.length) return [];
  const items = await q<IRow>("select * from agent_proposal_items where proposal_id = any($1::text[])", [ps.map((p) => p.id)]);
  return ps.map((p) => toProposal(p, items));
}

// Open batches per inbox, for the badge: counts only, never the items and their conversation copies.
export async function openCounts(owner: string): Promise<Record<string, number>> {
  await housekeeping(owner);
  const rows = await q<{ account_email: string; n: number }>(
    "select account_email, count(*)::int as n from agent_proposals where owner_email = $1 and status = 'open' group by account_email",
    [owner],
  );
  return Object.fromEntries(rows.map((r) => [r.account_email, r.n]));
}

// Expires undecided batches older than EXPIRE_DAYS and deletes history older than HISTORY_DAYS: for
// every owner from the cron (owner null), for one owner when their list loads (at most every 10 minutes
// per server).
const lastHousekeeping = new Map<string, number>();
export async function housekeeping(owner: string | null): Promise<{ expired: number; purged: number }> {
  const key = owner ?? "";
  if (owner && Date.now() - (lastHousekeeping.get(key) || 0) < 10 * 60_000) return { expired: 0, purged: 0 };
  lastHousekeeping.set(key, Date.now());
  const expired = await q<{ proposal_id: string }>(EXPIRE_ITEMS_SQL, [EXPIRE_DAYS, owner]);
  for (const pid of new Set(expired.map((r) => r.proposal_id))) await refreshStatus(pid);
  const purged = await q<{ id: string }>(PURGE_SQL, [HISTORY_DAYS, owner]);
  return { expired: new Set(expired.map((r) => r.proposal_id)).size, purged: purged.length };
}

// Items of open batches whose conversation is no longer in the Inbox (the owner dealt with it themselves)
// expire, so a batch doesn't ask about mail that is already handled. Only for "done", which would
// change nothing; other actions still make sense on archived mail.
export async function expireHandled(owner: string, box: MailProvider, account: string): Promise<number> {
  const rows = await q<{ id: string; thread_id: string; proposal_id: string }>(
    `select i.id, i.thread_id, i.proposal_id from agent_proposal_items i join agent_proposals p on p.id = i.proposal_id
     where p.owner_email = $1 and p.account_email = $2 and p.status = 'open' and i.status = 'pending' and i.action = 'done'`,
    [owner, account],
  );
  if (!rows.length) return 0;
  const still = new Set((await box.summaries([...new Set(rows.map((r) => r.thread_id))])).filter((t) => t.inInbox).map((t) => t.id));
  const gone = rows.filter((r) => !still.has(r.thread_id));
  if (!gone.length) return 0;
  await q("update agent_proposal_items set status = 'expired', decided_by = 'Already handled', decided_at = now() where id = any($1::text[]) and status = 'pending'", [gone.map((r) => r.id)]);
  for (const pid of new Set(gone.map((r) => r.proposal_id))) await refreshStatus(pid);
  return gone.length;
}

async function refreshStatus(proposalId: string) {
  const items = await q<{ status: ProposalItem["status"] }>("select status from agent_proposal_items where proposal_id = $1", [proposalId]);
  const status = proposalStatus(items);
  await q("update agent_proposals set status = $2, decided_at = case when $2 = 'open' then null else coalesce(decided_at, now()) end where id = $1", [proposalId, status]);
}

// What applying an item needs to start afterwards: an unsubscribe runs after its 6 s undo window, in
// the background (the route schedules it).
export type Applied = { items: ProposalItem[]; unsubscribes: string[] };

// Does one approved item, through the same calls the owner's own keys make.
async function applyOne(owner: string, box: MailProvider, p: PRow, it: ProposalItem): Promise<{ ok: boolean; result: NonNullable<ProposalItem["result"]>; unsubscribeId?: string }> {
  const account = p.account_email;
  try {
    switch (it.action) {
      case "unsubscribe": {
        await box.act([it.threadId], "unsubscribe");
        const id = await createUnsubscribe(owner, account, it.threadId);
        return { ok: true, result: { note: "Unsubscribing", unsubscribeId: id }, unsubscribeId: id };
      }
      case "remind": {
        const r = await remindThread(owner, box, it.threadId, it.params.at ?? null, it.params.condition);
        return { ok: true, result: { note: "Reminder set", leftInbox: r.leftInbox } };
      }
      case "label":
        await box.label([it.threadId], it.params.label || "", true);
        return { ok: true, result: { note: `Labelled ${it.params.label}` } };
      case "draft_reply":
        return { ok: true, result: { note: "The reply waits in Agent drafts" } };
      case "reply": {
        // A draft in Agent drafts under the proposer's name; the owner sends it from there. Never sent here.
        const body = it.params.body?.trim();
        if (!body) return { ok: false, result: { note: "The reply has no text" } };
        const d = await saveReplyDraft(owner, box, it.threadId, body, { label: p.agent_label || "Agent", tokenId: p.token_id });
        return { ok: true, result: { note: "Draft waits in Agent drafts", reviewId: d.reviewId } };
      }
      default:
        await box.act([it.threadId], it.action);
        return { ok: true, result: {} };
    }
  } catch (e) {
    return { ok: false, result: { note: e instanceof Error ? e.message : String(e) } };
  }
}

async function applyItems(owner: string, proposalId: string, rows: IRow[]): Promise<Applied> {
  const p = await q<PRow>("select * from agent_proposals where id = $1", [proposalId]);
  const box = await mailboxFor(owner, p[0].account_email);
  const out: Applied = { items: [], unsubscribes: [] };
  for (const r of rows) {
    const it = toItem(r);
    const done = await applyOne(owner, box, p[0], it);
    await q("update agent_proposal_items set status = $2, result = $3::jsonb where id = $1", [it.id, done.ok ? "applied" : "failed", JSON.stringify(done.result)]);
    if (done.unsubscribeId) out.unsubscribes.push(done.unsubscribeId);
    // The action log (lib/learning.ts): an agent proposed it and the owner approved (or allowed) it.
    if (done.ok) await logActions(owner, box, [it.threadId], (it.action === "reply" || it.action === "draft_reply" ? "reply_draft" : it.action) as LoggedAction, "agent", p[0].agent_label || "Agent", new Map([[it.threadId, (it.thread.fromEmail || "").toLowerCase()]]));
    out.items.push({ ...it, status: done.ok ? "applied" : "failed", result: done.result });
  }
  return out;
}

// The owner approves and/or dismisses items of one proposal ("all" = every waiting one). Each item is
// claimed once (DECIDE_ITEMS_SQL), so the phone and the Mac can't both apply it. `by` goes in the log.
// "on" approves the items whose switch is on and dismisses the rest (splitApprove), deciding the batch.
export async function decideProposal(owner: string, id: string, choice: { approve?: string[] | "all" | "on"; dismiss?: string[] | "all" }, by: string): Promise<Applied & { proposal: Proposal }> {
  const p = await getProposal(owner, id);
  if (!p) throw new HttpError(404, "No such proposal");
  if (choice.approve === "on") {
    const split = splitApprove(p.items);
    choice = { approve: split.approve, dismiss: split.dismiss };
  }
  const waiting = p.items.filter((i) => i.status === "pending").map((i) => i.id);
  const pick = (v: string[] | "all" | "on" | undefined) => (v === "all" ? waiting : v === "on" ? [] : (v || []).filter((x) => waiting.includes(x)));
  const approve = pick(choice.approve);
  const dismiss = pick(choice.dismiss).filter((x) => !approve.includes(x));
  let applied: Applied = { items: [], unsubscribes: [] };
  if (approve.length) {
    const claimed = await q<IRow>(DECIDE_ITEMS_SQL, [owner, approve, "approved", by]);
    applied = await applyItems(owner, id, claimed);
  }
  if (dismiss.length) await q(DECIDE_ITEMS_SQL, [owner, dismiss, "dismissed", by]);
  await refreshStatus(id);
  await noteProposalOutcome(id);
  const via = by.endsWith("(iPhone)") ? "iphone" : "page";
  if (approve.length) await audit({ owner, actor: ownerActor(), action: "proposal.approve", inbox: p.account, target: id, details: { items: approve.length, applied: applied.items.length, via } });
  if (dismiss.length) await audit({ owner, actor: ownerActor(), action: "proposal.dismiss", inbox: p.account, target: id, details: { items: dismiss.length, via } });
  return { ...applied, proposal: (await getProposal(owner, id))! };
}

// The batch's Undo (Z): puts every applied item back, once.
export async function undoItems(owner: string, id: string, itemIds: string[]): Promise<Proposal> {
  const rows = await q<IRow>(UNDO_ITEMS_SQL, [owner, itemIds]);
  const p = await q<PRow>("select * from agent_proposals where owner_email = $1 and id = $2", [owner, id]);
  if (!p[0]) throw new HttpError(404, "No such proposal");
  const box = await mailboxFor(owner, p[0].account_email);
  for (const it of rows.map(toItem)) {
    const back = undoOf(it.action);
    try {
      if (back === "cancel_reminder") {
        await cancelReminder(owner, p[0].account_email, it.threadId, "Undone");
        if (it.result?.leftInbox) await box.act([it.threadId], "undone");
      } else if (back === "unlabel") await box.label([it.threadId], it.params.label || "", false);
      else if (back === "discard_draft") {
        if (it.result?.reviewId) await decidePending(owner, it.result.reviewId, "discard");
      }
      else if (back) await box.act([it.threadId], back as ThreadAction);
    } catch (e) {
      log.error("proposal undo", e);
    }
  }
  await noteProposalOutcome(id);
  if (rows.length) await audit({ owner, actor: ownerActor(), action: "proposal.undo", inbox: p[0].account_email, target: id, details: { undone: rows.length } });
  return (await getProposal(owner, id))!;
}

// Items the agent may do on its own (its token's permissions) are applied at once and logged as such.
export async function applyAllowed(owner: string, proposal: Proposal, label: string, may: Permission[]): Promise<Applied> {
  const ids = proposal.items.filter((i) => i.status === "pending" && allowedWithoutAsking(i.action, may)).map((i) => i.id);
  if (!ids.length) return { items: [], unsubscribes: [] };
  const claimed = await q<IRow>(DECIDE_ITEMS_SQL, [owner, ids, "approved", `${label || "Agent"} (allowed)`]);
  const out = await applyItems(owner, proposal.id, claimed);
  await refreshStatus(proposal.id);
  if (claimed.length) await audit({ owner, actor: agentActor(proposal.tokenId, label), action: "proposal.auto_apply", inbox: proposal.account, target: proposal.id, details: { items: claimed.length, applied: out.items.length } });
  return out;
}

// The owner changes one waiting item: its switch, its action, the reminder's time, the label or the
// reply's text (editItem). Returns the whole proposal.
export async function editProposalItem(owner: string, id: string, itemId: string, edit: ItemEdit): Promise<Proposal> {
  const p = await getProposal(owner, id);
  const it = p?.items.find((i) => i.id === itemId);
  if (!p || !it) throw new HttpError(404, "No such item");
  const settings = await getSettings(owner);
  const next = editItem(it, edit, (w) => {
    const o = parseWhen(w, Date.now(), settings);
    return o ? o.at : undefined;
  });
  if (typeof next === "string") throw new HttpError(400, next);
  // The agent's original is kept the first time the owner changes the action or its details (compared
  // here: the stored params are ciphertext, which differs on every write).
  const changed = next.action !== it.action || !sameParams(next.params, it.params);
  const original = changed && !it.proposed ? itemIn.json({ action: it.action, params: it.params }) : null;
  const rows = await q(EDIT_ITEM_SQL, [owner, itemId, next.action, itemIn.json(next.params), next.included, original]);
  if (!rows.length) throw new HttpError(409, "That item was already decided");
  return (await getProposal(owner, id))!;
}

// Same params, whatever order the keys came in.
function sameParams(a: ItemParams, b: ItemParams): boolean {
  const norm = (p: ItemParams) => JSON.stringify(Object.entries(p).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
  return norm(a) === norm(b);
}

// × on an item: it leaves the batch (logged as dismissed, so agents learn from it).
export async function removeProposalItem(owner: string, id: string, itemId: string, by: string): Promise<Proposal> {
  const p = await getProposal(owner, id);
  if (!p || !p.items.some((i) => i.id === itemId)) throw new HttpError(404, "No such item");
  await q(DECIDE_ITEMS_SQL, [owner, [itemId], "dismissed", `${by} (removed)`]);
  await refreshStatus(id);
  await noteProposalOutcome(id);
  await audit({ owner, actor: ownerActor(), action: "proposal.remove", inbox: p.account, target: id, details: { items: 1, via: by.endsWith("(iPhone)") ? "iphone" : "page" } });
  return (await getProposal(owner, id))!;
}

// How many batches are in History (decided, turned down or expired, last HISTORY_DAYS), and how
// many items in them were carried out: what left Agent proposals.
// `byAccount`: batches per inbox, since Agent proposals shows the inbox the owner is in.
export async function historyCount(owner: string): Promise<{ batches: number; applied: number; byAccount: Record<string, number> }> {
  const r = await q<{ account_email: string; b: string | number; a: string | number }>(
    `select p.account_email, count(distinct p.id) as b, count(i.id) filter (where i.status = 'applied') as a
     from agent_proposals p left join agent_proposal_items i on i.proposal_id = p.id where p.owner_email = $1 and p.status <> 'open'
     group by p.account_email`,
    [owner],
  );
  return {
    batches: r.reduce((n, x) => n + Number(x.b || 0), 0),
    applied: r.reduce((n, x) => n + Number(x.a || 0), 0),
    byAccount: Object.fromEntries(r.map((x) => [x.account_email, Number(x.b || 0)])),
  };
}

// Open proposals' waiting items, for the badge.
export async function openProposalCount(owner: string): Promise<number> {
  const r = await q<{ n: string | number }>("select count(*) as n from agent_proposals where owner_email = $1 and status = 'open'", [owner]);
  return Number(r[0]?.n || 0);
}
