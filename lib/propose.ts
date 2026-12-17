// Agents proposing inbox work (handoff 04, docs/REFERENCE.md "Agents handling the inbox"): an agent sends a
// batch (archive these, unsubscribe from those, remind me Tuesday…), the owner approves all, some or none
// in Agent proposals, and only then does anything happen, through the same actions they use themselves.
// Pure and shared with the client: actions, the permission gate, item cleaning, undo, the SQL.

export type ProposalAction = "done" | "undone" | "trash" | "untrash" | "star" | "unstar" | "read" | "unread" | "unsubscribe" | "remind" | "label" | "draft_reply" | "reply";
export const PROPOSAL_ACTIONS: ProposalAction[] = ["done", "undone", "trash", "untrash", "star", "unstar", "read", "unread", "unsubscribe", "remind", "label", "draft_reply", "reply"];

// What the owner can switch an item to before approving (the item's action menu), in menu order.
export const EDITABLE_ACTIONS: ProposalAction[] = ["done", "remind", "reply", "unsubscribe", "star", "label"];

// What a token may do without asking (Agent access, per token). Everything else waits for the owner.
// Trash, archive, unsubscribe and reminders always ask.
export type Permission = "read" | "star" | "label";
export const PERMISSIONS: { id: Permission; label: string; actions: ProposalAction[] }[] = [
  { id: "read", label: "Mark read / unread", actions: ["read", "unread"] },
  { id: "star", label: "Star / unstar", actions: ["star", "unstar"] },
  { id: "label", label: "Add labels", actions: ["label"] },
];

export function cleanPermissions(v: unknown): Permission[] {
  const ids = new Set(PERMISSIONS.map((p) => p.id));
  return Array.isArray(v) ? [...new Set(v.map(String).filter((x): x is Permission => ids.has(x as Permission)))] : [];
}

// May this token do `action` on its own? Never for trash (it always needs the owner's explicit OK).
export function allowedWithoutAsking(action: ProposalAction, may: Permission[]): boolean {
  if (action === "trash") return false;
  return PERMISSIONS.some((p) => may.includes(p.id) && p.actions.includes(action));
}

// `body` is a reply's drafted text (plain text; approving puts it in Agent drafts, never sends it).
export type ItemParams = { at?: number | null; condition?: "no_reply" | "always"; label?: string; reviewId?: string; body?: string };
// `expired`: never decided, and the batch aged out (EXPIRE_DAYS) or the conversation left the Inbox.
export type ItemStatus = "pending" | "approved" | "applied" | "failed" | "dismissed" | "undone" | "expired";
export type ThreadSnap = { from: string; subject: string; snippet: string; fromEmail?: string };

export type ProposalItem = {
  id: string;
  threadId: string;
  action: ProposalAction;
  params: ItemParams;
  reason: string;
  thread: ThreadSnap;
  status: ItemStatus;
  result: { note?: string; leftInbox?: boolean; unsubscribeId?: string; reviewId?: string } | null;
  decidedBy: string | null; // the owner's name (web), "<name> (iPhone)", or "<agent> (allowed)" (lib/owner.ts decidedBy)
  decidedAt: number | null;
  included: boolean; // the item's switch: Approve runs only the items that are on
  proposed: { action: ProposalAction; params: ItemParams } | null; // what the agent first proposed, once the owner changed it
};

export type Proposal = {
  id: string;
  account: string;
  agent: string; // short name for the chip
  requestedBy: string; // the token's label
  tokenId: string | null;
  title: string;
  rationale: string;
  status: "open" | "done" | "dismissed" | "expired";
  createdAt: number;
  decidedAt: number | null;
  source: "agent" | "auto"; // auto: a scheduled pass (lib/autotriage.ts)
  model: string | null; // the model that wrote it, when known ("Claude Opus 5.5")
  items: ProposalItem[];
};

// One raw item from an agent, checked. `parseWhen` turns "tuesday 9am" into a time (lib/remind.ts),
// so the owner sees exactly when it would come back. Returns an error string instead of throwing so a
// batch can report every bad item at once.
export function cleanItem(
  raw: Record<string, unknown>,
  parseWhen: (when: string) => number | null | undefined,
): { threadId: string; action: ProposalAction; params: ItemParams; reason: string } | string {
  const threadId = String(raw.thread_id ?? "").trim();
  const action = String(raw.action ?? "").trim() as ProposalAction;
  if (!threadId) return "thread_id missing";
  if (!PROPOSAL_ACTIONS.includes(action)) return `unknown action "${action}" (use ${PROPOSAL_ACTIONS.join(", ")})`;
  const reason = String(raw.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const params: ItemParams = {};
  if (action === "remind") {
    const when = String(raw.when ?? raw.at ?? "").trim();
    const at = when ? parseWhen(when) : undefined;
    if (at === undefined) return `couldn't read when "${when}" (try "tuesday 9am", "3 days", "someday" or an ISO time)`;
    if (at !== null && at < Date.now() - 60_000) return "that time has passed";
    params.at = at;
    const c = String(raw.condition ?? "");
    if (c) params.condition = c === "regardless" || c === "always" ? "always" : "no_reply";
  }
  if (action === "label") {
    const label = String(raw.label ?? "").trim().slice(0, 80);
    if (!label || /^(inbox|sent|draft|trash|spam|starred|unread|important)$/i.test(label)) return "label needs a name of your own (not a system label)";
    params.label = label;
  }
  if (action === "draft_reply") {
    const reviewId = String(raw.review_id ?? "").trim();
    if (!reviewId) return "draft_reply needs review_id (make the reply with create_draft first)";
    params.reviewId = reviewId;
  }
  if (action === "reply") {
    const body = cleanBody(raw.body);
    if (!body) return "reply needs body (the reply's text; it becomes a draft in Agent drafts once {owner} approves)";
    params.body = body;
  }
  return { threadId, action, params, reason };
}

export const MAX_REPLY_CHARS = 5000;
export function cleanBody(v: unknown): string {
  return String(v ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim()
    .slice(0, MAX_REPLY_CHARS);
}

// The owner's change to a waiting item before approving: its switch, its action (Done → Remind me), the
// reminder's time, the label, or the reply's text. Returns the item's new action and params, or an
// error. `parseWhen` as in cleanItem. Changing to Reply keeps the old text, or starts empty.
export type ItemEdit = { included?: boolean; action?: string; when?: string; at?: number | null; label?: string; body?: string };
export function editItem(
  item: Pick<ProposalItem, "action" | "params" | "status" | "included">,
  edit: ItemEdit,
  parseWhen: (when: string) => number | null | undefined,
): { action: ProposalAction; params: ItemParams; included: boolean } | string {
  if (item.status !== "pending") return "That item was already decided";
  const action = (edit.action ?? item.action) as ProposalAction;
  const switching = action !== item.action;
  if (switching && !EDITABLE_ACTIONS.includes(action)) return `can't change to "${action}"`;
  const params: ItemParams = {};
  if (action === "remind") {
    if (edit.when !== undefined) {
      const at = parseWhen(edit.when);
      if (at === undefined) return `couldn't read when "${edit.when}"`;
      params.at = at;
    } else if (edit.at !== undefined) params.at = edit.at;
    else if (!switching) params.at = item.params.at ?? null;
    else return "Remind me needs a time";
    if (params.at != null && params.at < Date.now() - 60_000) return "that time has passed";
    if (!switching && item.params.condition) params.condition = item.params.condition;
  }
  if (action === "label") {
    const label = (edit.label ?? (switching ? "" : item.params.label) ?? "").trim().slice(0, 80);
    if (!label || /^(inbox|sent|draft|trash|spam|starred|unread|important)$/i.test(label)) return "label needs a name of your own";
    params.label = label;
  }
  if (action === "reply") params.body = edit.body !== undefined ? cleanBody(edit.body) : item.params.body || "";
  if (action === "draft_reply") params.reviewId = item.params.reviewId;
  return { action, params, included: edit.included ?? item.included };
}

// Approve runs the waiting items that are on; the ones switched off are dismissed with it, so the
// batch is decided in one go and leaves the list. A reply with no text can't be approved.
export function splitApprove(items: Pick<ProposalItem, "id" | "status" | "included" | "action" | "params">[]): { approve: string[]; dismiss: string[] } {
  const waiting = items.filter((i) => i.status === "pending");
  const on = (i: (typeof waiting)[number]) => i.included && !(i.action === "reply" && !i.params.body?.trim());
  return { approve: waiting.filter(on).map((i) => i.id), dismiss: waiting.filter((i) => !on(i)).map((i) => i.id) };
}

// The primary button: "Approve 7 of 12" (or "Approve all 12" when every waiting item is on).
export function approveLabel(items: Pick<ProposalItem, "id" | "status" | "included" | "action" | "params">[]): string {
  const { approve, dismiss } = splitApprove(items);
  const n = approve.length + dismiss.length;
  if (!approve.length) return "Nothing to approve";
  return dismiss.length ? `Approve ${approve.length} of ${n}` : n === 1 ? "Approve" : `Approve all ${n}`;
}

// The action that puts an applied item back. `remind` is undone by cancelling the reminder (and, if
// it took the conversation out of the Inbox, putting it back); `draft_reply` changed nothing.
export function undoOf(action: ProposalAction): ProposalAction | "resubscribe" | "cancel_reminder" | "unlabel" | "discard_draft" | null {
  switch (action) {
    case "done":
      return "undone";
    case "undone":
      return "done";
    case "trash":
      return "untrash";
    case "untrash":
      return "trash";
    case "star":
      return "unstar";
    case "unstar":
      return "star";
    case "read":
      return "unread";
    case "unread":
      return "read";
    case "unsubscribe":
      return "resubscribe";
    case "remind":
      return "cancel_reminder";
    case "label":
      return "unlabel";
    case "draft_reply":
      return null;
    case "reply":
      return "discard_draft";
  }
}

// How a group of items is headed on the card.
export function groupTitle(action: ProposalAction, n: number, params?: ItemParams): string {
  const c = (one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  switch (action) {
    case "done":
      return `Archive ${c("conversation")}`;
    case "undone":
      return `Back to Inbox: ${c("conversation")}`;
    case "trash":
      return `Trash ${c("conversation")}`;
    case "untrash":
      return `Restore from Trash: ${c("conversation")}`;
    case "star":
      return `Star ${c("conversation")}`;
    case "unstar":
      return `Unstar ${c("conversation")}`;
    case "read":
      return `Mark read: ${c("conversation")}`;
    case "unread":
      return `Mark unread: ${c("conversation")}`;
    case "unsubscribe":
      return `Unsubscribe from ${c("sender")}`;
    case "remind":
      return `Remind me: ${c("conversation")}`;
    case "label":
      return `Label “${params?.label || ""}”: ${c("conversation")}`;
    case "draft_reply":
      return `Draft ${c("reply", "replies")} (in Agent drafts)`;
    case "reply":
      return `Reply: ${c("conversation")} (drafts, not sent)`;
  }
}

// Items in display order, grouped by action (and label name).
export function groupItems(items: ProposalItem[]): { key: string; action: ProposalAction; title: string; items: ProposalItem[] }[] {
  const out = new Map<string, { key: string; action: ProposalAction; title: string; items: ProposalItem[] }>();
  for (const it of items) {
    const key = it.action === "label" ? `label:${it.params.label}` : it.action;
    if (!out.has(key)) out.set(key, { key, action: it.action, title: "", items: [] });
    out.get(key)!.items.push(it);
  }
  return [...out.values()].map((g) => ({ ...g, title: groupTitle(g.action, g.items.length, g.items[0].params) }));
}

// The proposal's own status once its items change: open while any item waits; expired when nothing
// was done and something aged out.
export function proposalStatus(items: { status: ItemStatus }[]): Proposal["status"] {
  if (items.some((i) => i.status === "pending")) return "open";
  if (items.every((i) => i.status === "dismissed" || i.status === "expired")) return items.some((i) => i.status === "expired") ? "expired" : "dismissed";
  return "done";
}

// Backlog: only open batches are in Agent proposals; done, dismissed and expired ones move to History
// at once, are kept HISTORY_DAYS, then deleted. An open batch nobody decided expires after EXPIRE_DAYS.
export const HISTORY_DAYS = 30;
export const EXPIRE_DAYS = 7;
export const inMainList = (p: Pick<Proposal, "status">) => p.status === "open";

// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const PROPOSAL_SCHEMA = `
create table if not exists agent_proposals (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  token_id text,
  agent_label text not null default '',
  title text not null default '',
  rationale text not null default '',
  status text not null default 'open',
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists agent_proposals_owner on agent_proposals (owner_email, status, created_at);
create table if not exists agent_proposal_items (
  id text primary key,
  proposal_id text not null references agent_proposals(id) on delete cascade,
  position integer not null default 0,
  thread_id text not null,
  action text not null,
  params jsonb not null default '{}',
  reason text not null default '',
  thread jsonb not null default '{}',
  status text not null default 'pending',
  result jsonb,
  decided_by text,
  decided_at timestamptz,
  undone_at timestamptz
);
create index if not exists agent_proposal_items_proposal on agent_proposal_items (proposal_id, position);
alter table api_tokens add column if not exists may_act jsonb not null default '[]';
alter table agent_proposals add column if not exists source text not null default 'agent';
alter table agent_proposals add column if not exists model text;
alter table agent_proposal_items add column if not exists included boolean not null default true;
alter table agent_proposal_items add column if not exists proposed jsonb;
create index if not exists agent_proposals_decided on agent_proposals (status, decided_at);
`;

// The owner's decision on items: one conditional update, so an item is approved (or dismissed) once, even
// with the phone and the Mac open. $1 owner, $2 item ids, $3 new status (approved | dismissed), $4 who.
export const DECIDE_ITEMS_SQL = `update agent_proposal_items i set status = $3, decided_by = $4, decided_at = now()
  from agent_proposals p
  where i.proposal_id = p.id and p.owner_email = $1 and i.id = any($2::text[]) and i.status = 'pending'
  returning i.*`;

// Undo: only items that were applied, once. $1 owner, $2 item ids.
export const UNDO_ITEMS_SQL = `update agent_proposal_items i set status = 'undone', undone_at = now()
  from agent_proposals p
  where i.proposal_id = p.id and p.owner_email = $1 and i.id = any($2::text[]) and i.status = 'applied'
  returning i.*`;

// The owner's change to one waiting item (editItem), once and only while it waits. The first change keeps
// what the agent proposed in `proposed`, for the learning notes: lib/proposals.ts passes it as $6 when
// this edit changes the action or params (null otherwise), and a value already kept stays. $1 owner,
// $2 item id, $3 action, $4 params, $5 included, $6 the agent's original ({action, params}) or null.
export const EDIT_ITEM_SQL = `update agent_proposal_items i set
    proposed = coalesce(i.proposed, $6::jsonb),
    action = $3, params = $4::jsonb, included = $5
  from agent_proposals p
  where i.proposal_id = p.id and p.owner_email = $1 and i.id = $2 and i.status = 'pending'
  returning i.*`;

// Open batches older than EXPIRE_DAYS: their waiting items expire (nothing happens to the mail).
// Returns the proposals touched, whose status is then refreshed. $1 days, $2 owner (null: everyone's).
export const EXPIRE_ITEMS_SQL = `update agent_proposal_items i set status = 'expired', decided_by = 'Expired', decided_at = now()
  from agent_proposals p
  where i.proposal_id = p.id and p.status = 'open' and i.status = 'pending' and p.created_at < now() - make_interval(days => $1::int)
    and ($2::text is null or p.owner_email = $2)
  returning i.proposal_id`;

// History is kept HISTORY_DAYS after a batch was decided, then deleted (items go with it). $1 days,
// $2 owner (null: everyone's).
export const PURGE_SQL = `delete from agent_proposals where status <> 'open' and coalesce(decided_at, created_at) < now() - make_interval(days => $1::int)
  and ($2::text is null or owner_email = $2) returning id`;
