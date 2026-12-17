// The audit log (roadmap M4.5, docs/OPEN-SOURCE-PLAN.md 5.3): one append-only row per thing that
// matters having happened: a send, a decision on an agent's draft or proposal, an agent's action over
// MCP, a token or model key added or taken away, a setting changed, an export, a deletion, a sign-in.
// Who (the owner, an agent token, a worker, the system), what, when, which inbox and which ids.
//
// **Never mail content.** No bodies, no subjects, no recipients' addresses (only how many). Every
// event passes through cleanEvent(), which keeps only the fields below and, in `details`, only the
// keys DETAILS names, each with its own shape: counts are numbers, flags booleans, and the few words
// one of a fixed list (`via`, `area`, `kind`, `source`) or a lowercase id (`provider`). A subject or a
// body can't fit through any of them (test/audit.test.ts tries). Pure; lib/auditlog.ts writes and reads the table.

import { tenantSql } from "./tenancy.ts";

// Kept this long, then the daily `ops` task (lib/schedule.ts) deletes them.
export const AUDIT_KEEP_DAYS = 365;

export const ACTOR_KINDS = ["owner", "agent", "worker", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
// `id`: the token's or worker's id, or the scheduled task's name; `label`: the agent's name as the
// owner sees it in Agent access (a name the owner or the agent gave the token, not mail).
export type Actor = { kind: ActorKind; id?: string | null; label?: string | null };

// Every action, by group (the Activity card's filter). Adding one: put it here and give it words in
// ACTION_WORDS.
export const AUDIT_ACTIONS = {
  sends: ["send", "send_failed", "send.schedule", "send.unschedule"],
  review: ["review.send", "review.schedule", "review.return", "review.discard"],
  proposals: ["proposal.create", "proposal.approve", "proposal.dismiss", "proposal.remove", "proposal.undo", "proposal.auto_apply"],
  agents: [
    "mcp.create_draft",
    "mcp.request_send",
    "mcp.revise_draft",
    "mcp.send_approved_email",
    "mcp.propose_actions",
    "mcp.triage",
    "mcp.set_reminder",
    "mcp.cancel_reminder",
    "mcp.create_snippet",
    "mcp.save_profile",
    "mcp.complete_unsubscribe",
  ],
  access: ["token.create", "token.revoke", "token.pause", "token.resume", "token.change", "worker.create", "worker.revoke", "ai_key.add", "ai_key.remove", "zoom.connect", "zoom.disconnect"],
  account: ["signin", "signout", "inbox.link", "settings.change", "data.export", "audit.export", "account.delete"],
  // Mail deleted forever (lib/forever.ts): Shred, Delete forever, Empty Trash, Free up space, retention rules.
  deletions: ["mail.delete_forever", "retention.save", "retention.switch", "retention.remove"],
  // The edition's own (lib/edition.ts; the cloud's sign-up, plans and invites). A self-hosted copy writes none.
  plan: ["account.signup", "plan.change", "invite.create", "invite.use", "limit.refused", "routing.change"],
} as const;
export type AuditGroup = keyof typeof AUDIT_ACTIONS;
export type AuditAction = (typeof AUDIT_ACTIONS)[AuditGroup][number];
export const AUDIT_GROUPS = Object.keys(AUDIT_ACTIONS) as AuditGroup[];
const ALL_ACTIONS = new Set<string>(Object.values(AUDIT_ACTIONS).flat());
export const isAuditAction = (a: string): a is AuditAction => ALL_ACTIONS.has(a);

// The MCP tools that change something (the read-only ones aren't logged: they'd drown the rest).
export const AUDITED_TOOLS = new Set(AUDIT_ACTIONS.agents.map((a) => a.slice(4)));

// What each detail key may hold. Nothing else is stored.
type Shape = "count" | "flag" | "id" | readonly string[];
export const DETAILS: Record<string, Shape> = {
  recipients: "count", // how many people an email went to (never who)
  delivered: "count",
  failed: "count",
  items: "count",
  approved: "count",
  dismissed: "count",
  undone: "count",
  applied: "count",
  rows: "count",
  tables: "count",
  inboxes: "count",
  revoked: "count",
  kept: "count",
  files: "count",
  version: "count",
  tracked: "flag",
  ok: "flag",
  edited: "flag",
  canSend: "flag",
  markedDone: "flag",
  founder: "flag",
  limit: "count",
  deleted: "count", // how many conversations or emails were deleted forever
  days: "count", // a retention rule's age
  more: "flag",
  on: "flag",
  how: ["shred", "delete", "empty", "cleanup", "rule"],
  group: ["trash", "spam", "large", "files", "promotions", "codes"],
  rule: ["sender", "label", "category", "codes"],
  plan: ["angel", "starter", "pro", "unlimited", "none", "trial", "comp"],
  status: ["active", "trialing", "past_due", "canceled", "unpaid", "incomplete", "incomplete_expired", "paused", "none"],
  interval: ["month", "year"],
  bucket: ["emails", "premium", "cheap", "mailboxes"],
  via: ["composer", "page", "chat", "iphone", "web", "app", "scheduled", "edit", "zoom"], // where the owner (or agent) did it
  area: ["mail", "reminders", "autotriage", "signature", "voice", "ai", "plan"], // which settings
  kind: ["draft", "send_request", "token", "worker", "oauth", "profile_model", "draft_model", "voice_model", "house_fallback", "usage_limit"],
  skill: ["sort", "triage", "profile", "voice", "draft", "factcheck", "summary", "extract"], // the cloud's routing table
  source: ["agent", "auto"],
  provider: "id", // a model connection's id (anthropic, openai-2, ollama, …)
};

// A connection id: lowercase letters, digits and - _ only, at most 40 long.
const LOWER_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// An id of ours or Gmail's (a review id, a proposal id, a token id, a thread id).
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const EMAIL = /^[^\s@<>"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
// An agent's name: one line, no address in it, short.
const LABEL_MAX = 60;

export type AuditInput = {
  owner: string;
  actor: Actor;
  action: AuditAction;
  inbox?: string | null;
  target?: string | null;
  details?: Record<string, unknown>;
};

export type AuditRow = {
  owner_email: string;
  actor_kind: ActorKind;
  actor_id: string | null;
  actor_label: string | null;
  action: AuditAction;
  inbox: string | null;
  target: string | null;
  details: Record<string, number | boolean | string>;
};

const lower = (s: string) => s.trim().toLowerCase();

export function cleanLabel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const one = v.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!one || /@/.test(one)) return null;
  return one.slice(0, LABEL_MAX);
}

export function cleanDetails(raw: Record<string, unknown> | undefined): AuditRow["details"] {
  const out: AuditRow["details"] = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const shape = DETAILS[k];
    if (shape === "count" && typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1e9) out[k] = v;
    else if (shape === "flag" && typeof v === "boolean") out[k] = v;
    else if (shape === "id" && typeof v === "string" && LOWER_ID.test(v)) out[k] = v;
    else if (Array.isArray(shape) && typeof v === "string" && shape.includes(v)) out[k] = v;
  }
  return out;
}

// The row as it goes into the table, or null when it can't be stored (an unknown action, no owner).
export function cleanEvent(e: AuditInput): AuditRow | null {
  const owner = typeof e.owner === "string" ? lower(e.owner) : "";
  if (!EMAIL.test(owner) || !isAuditAction(e.action) || !ACTOR_KINDS.includes(e.actor?.kind)) return null;
  const inbox = typeof e.inbox === "string" && EMAIL.test(lower(e.inbox)) ? lower(e.inbox) : null;
  const id = typeof e.actor.id === "string" && ID.test(e.actor.id) ? e.actor.id : null;
  return {
    owner_email: owner,
    actor_kind: e.actor.kind,
    actor_id: id,
    actor_label: e.actor.kind === "owner" ? null : cleanLabel(e.actor.label),
    action: e.action,
    inbox,
    target: typeof e.target === "string" && ID.test(e.target) ? e.target : null,
    details: cleanDetails(e.details),
  };
}

// ---- The table (a numbered migration in lib/migrations.ts) ----

// Append-only: a trigger refuses every update. Rows only go away by age (PURGE_AUDIT_SQL) or with
// the owner's account (lib/datamap.ts).
export const AUDIT_SCHEMA = `
create table if not exists audit_events (
  id bigserial primary key,
  at timestamptz not null default now(),
  owner_email text not null,
  actor_kind text not null,
  actor_id text,
  actor_label text,
  action text not null,
  inbox text,
  target text,
  details jsonb not null default '{}'::jsonb
);
create index if not exists audit_events_owner_at on audit_events (owner_email, at desc);
create index if not exists audit_events_at on audit_events (at);
create or replace function audit_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events is append-only';
end $$;
drop trigger if exists audit_events_append_only on audit_events;
create trigger audit_events_append_only before update on audit_events for each row execute function audit_events_append_only();
${tenantSql("audit_events")}`;

// $1..$8 the row's fields (details as JSON). The account: the statement's (lib/tenancy.ts), else the
// owner's membership, else the one account, so an event written under the system scope (a scheduled
// task, the MCP lookup) still lands in its owner's account.
export const INSERT_AUDIT_SQL = `insert into audit_events (owner_email, actor_kind, actor_id, actor_label, action, inbox, target, details, account_id)
  values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, coalesce(
    nullif(nullif(current_setting('app.account_id', true), ''), '*'),
    (select account_id from account_members where owner_email = $1),
    'default'))`;

// The owner's newest events. $1 owner, $2 actions (text[], or null for all), $3 before this id (or
// null), $4 how many.
export const LIST_AUDIT_SQL = `select id, at, actor_kind, actor_id, actor_label, action, inbox, target, details from audit_events
  where owner_email = $1 and ($2::text[] is null or action = any($2::text[])) and ($3::bigint is null or id < $3::bigint)
  order by id desc limit $4`;

export const PURGE_AUDIT_SQL = `delete from audit_events where at < now() - interval '${AUDIT_KEEP_DAYS} days'`;

// ---- Reading it back ----

export type AuditEvent = {
  id: string;
  at: string;
  actor: { kind: ActorKind; id: string | null; label: string | null };
  action: AuditAction;
  inbox: string | null;
  target: string | null;
  details: AuditRow["details"];
};

export function toEvent(r: Record<string, unknown>): AuditEvent {
  const at = r.at instanceof Date ? r.at.toISOString() : new Date(String(r.at)).toISOString();
  return {
    id: String(r.id),
    at,
    actor: { kind: r.actor_kind as ActorKind, id: (r.actor_id as string) || null, label: (r.actor_label as string) || null },
    action: r.action as AuditAction,
    inbox: (r.inbox as string) || null,
    target: (r.target as string) || null,
    details: (r.details && typeof r.details === "object" ? r.details : {}) as AuditRow["details"],
  };
}

// The filter as the Activity card sends it: a group name, or nothing for everything.
export function actionsFor(group: unknown): AuditAction[] | null {
  return typeof group === "string" && group in AUDIT_ACTIONS ? [...AUDIT_ACTIONS[group as AuditGroup]] : null;
}

// What the Activity card says for each action.
export const ACTION_WORDS: Record<AuditAction, string> = {
  send: "Sent an email",
  send_failed: "A send failed",
  "send.schedule": "Scheduled an email to send later",
  "send.unschedule": "Took an email off the schedule",
  "review.send": "Sent an agent's email",
  "review.schedule": "Scheduled an agent's email to send later",
  "review.return": "Sent an agent's draft back",
  "review.discard": "Discarded an agent's draft",
  "proposal.create": "Proposed inbox actions",
  "proposal.approve": "Approved proposal items",
  "proposal.dismiss": "Dismissed proposal items",
  "proposal.remove": "Removed a proposal item",
  "proposal.undo": "Undid proposal items",
  "proposal.auto_apply": "Applied items it may do without asking",
  "mcp.create_draft": "Wrote a draft",
  "mcp.request_send": "Asked to send an email",
  "mcp.revise_draft": "Revised a draft",
  "mcp.send_approved_email": "Sent an approved email",
  "mcp.propose_actions": "Sent a proposal",
  "mcp.triage": "Triaged mail",
  "mcp.set_reminder": "Set a reminder",
  "mcp.cancel_reminder": "Cancelled a reminder",
  "mcp.create_snippet": "Saved a snippet",
  "mcp.save_profile": "Saved the profile",
  "mcp.complete_unsubscribe": "Finished an unsubscribe",
  "token.create": "Created an access token",
  "token.revoke": "Revoked an access token",
  "token.pause": "Turned an agent off",
  "token.resume": "Turned an agent back on",
  "token.change": "Changed what an agent may do",
  "worker.create": "Added a worker",
  "worker.revoke": "Removed a worker",
  "ai_key.add": "Saved a model connection",
  "ai_key.remove": "Removed a model connection",
  "zoom.connect": "Connected Zoom",
  "zoom.disconnect": "Disconnected Zoom",
  signin: "Signed in",
  signout: "Signed out",
  "inbox.link": "Linked an inbox",
  "settings.change": "Changed settings",
  "data.export": "Exported the account's data",
  "audit.export": "Exported the activity log",
  "account.delete": "Deleted the account's data",
  "mail.delete_forever": "Deleted mail forever",
  "retention.save": "Saved a retention rule",
  "retention.switch": "Switched a retention rule on or off",
  "retention.remove": "Removed a retention rule",
  "account.signup": "Signed up",
  "plan.change": "The plan changed",
  "invite.create": "Made beta invites",
  "invite.use": "Signed up with an invite",
  "limit.refused": "Stopped at the plan's limit",
  "routing.change": "Changed the model routing",
};

export const GROUP_WORDS: Record<AuditGroup, string> = {
  sends: "Sends",
  review: "Agent drafts",
  proposals: "Proposals",
  agents: "Agents over MCP",
  access: "Tokens and keys",
  account: "Account and settings",
  deletions: "Deleted forever",
  plan: "Plan and billing",
};

// An agent's MCP call that changed something, as one event: the tool, the inbox it named, the id it
// made or touched (review_id, proposal_id, id), whether it worked, and how many items it carried.
// Nothing from the arguments' text (to, subject, body) is read.
export function toolEvent(tool: string, args: Record<string, unknown>, out: unknown, ok: boolean): Pick<AuditInput, "action" | "inbox" | "target" | "details"> | null {
  if (!AUDITED_TOOLS.has(tool)) return null;
  const o = out && typeof out === "object" ? (out as Record<string, unknown>) : {};
  const target = [o.review_id, o.proposal_id, o.id, args.review_id, args.id].find((v) => typeof v === "string" && ID.test(v)) as string | undefined;
  const items = Array.isArray(args.items) ? args.items.length : Array.isArray(args.thread_ids) ? args.thread_ids.length : undefined;
  return {
    action: `mcp.${tool}` as AuditAction,
    inbox: typeof args.account === "string" ? args.account : typeof o.account === "string" ? o.account : null,
    target: target ?? null,
    details: { ok, ...(items !== undefined ? { items } : {}), ...(Array.isArray(args.attachments) ? { files: args.attachments.length } : {}) },
  };
}
