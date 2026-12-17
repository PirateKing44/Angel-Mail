// Every table the app keeps, and whose rows they are (roadmap F.8, docs/OPEN-SOURCE-PLAN.md 5.2):
// the one list "Export my data" and "Delete my account" both read. test/datamap.test.ts reads every
// `create table` in lib/ and fails when a table is missing here, so a new table can't be left out of
// either. Pure: the SQL is built here and run by lib/accountdata.ts with
//   $1 the owner, $2 the owner's inboxes (text[]), $3 whether the owner's account is theirs alone
//   (boolean: single mode, only one person may sign in, or the demo; multi mode, no other member),
//   $4 the owner's account (lib/tenancy.ts, F.4).
// Every table but the system ones has account_id, and every statement keeps to the owner's account.
// Mail itself stays in Gmail and is never part of either.

import { DEFAULT_ACCOUNT } from "./tenancy.ts";

export type Scope =
  // Rows with the owner's address in `column`.
  | { kind: "owner"; column: string }
  // Rows of the owner's inboxes, by address in `column` (export: every inbox; delete: the ones no other
  // owner has linked). `orNull`: rows from before inboxes were recorded count when the copy is theirs.
  | { kind: "inbox"; column: string; orNull?: boolean }
  // Rows that hang off another table's rows: `fk` points at `parent`.`key`.
  | { kind: "child"; parent: string; fk: string; key: string }
  // Shared by the account (snippets; the accounts row itself, by `column`): exported to every member,
  // deleted only when the owner is the account's only member ($3). Rows whose column equals `keep`
  // are never deleted (the one account of a single-account copy).
  | { kind: "account"; column: string; keep?: string }
  // Not personal data (registered app ids, used nonces, rate counters, migrations): neither.
  | { kind: "system" };

export type DataTable = {
  table: string;
  scope: Scope;
  // Columns never exported: secrets (encrypted keys and refresh tokens, token hashes, PKCE challenges).
  omit?: string[];
  what: string;
};

export const DATA_TABLES: DataTable[] = [
  { table: "accounts", scope: { kind: "account", column: "id", keep: DEFAULT_ACCOUNT }, what: "Your account" },
  { table: "account_members", scope: { kind: "owner", column: "owner_email" }, what: "Who belongs to your account" },
  { table: "google_accounts", scope: { kind: "inbox", column: "email" }, omit: ["refresh_token_enc", "access_token", "access_expires_at"], what: "Your inboxes (Google's tokens are left out)" },
  { table: "account_links", scope: { kind: "owner", column: "owner_email" }, what: "Which inboxes are linked to you" },
  { table: "snippets", scope: { kind: "account", column: "account_id" }, what: "Snippets (shared by your account)" },
  { table: "signatures", scope: { kind: "inbox", column: "account_email" }, what: "Signatures written in the app" },
  { table: "tracked_messages", scope: { kind: "inbox", column: "account_email", orNull: true }, what: "Tracked sends (subject, recipients, links)" },
  { table: "open_events", scope: { kind: "child", parent: "tracked_messages", fk: "tracked_id", key: "id" }, what: "Opens of tracked sends" },
  { table: "link_clicks", scope: { kind: "child", parent: "tracked_messages", fk: "tracked_id", key: "id" }, what: "Link clicks on tracked sends" },
  { table: "api_tokens", scope: { kind: "owner", column: "owner_email" }, omit: ["token_hash"], what: "Agent access tokens, sign-ins and workers (their secrets are left out)" },
  { table: "oauth_codes", scope: { kind: "owner", column: "owner_email" }, omit: ["code_hash", "code_challenge"], what: "Sign-in codes for connecting apps" },
  { table: "oauth_tokens", scope: { kind: "child", parent: "api_tokens", fk: "grant_id", key: "id" }, omit: ["token_hash"], what: "Connected apps' access and refresh tokens (hashes left out)" },
  { table: "oauth_clients", scope: { kind: "system" }, what: "Apps that registered to connect (shared, no personal data)" },
  { table: "used_nonces", scope: { kind: "system" }, what: "One-time codes already used" },
  { table: "pending_sends", scope: { kind: "owner", column: "owner_email" }, what: "Agent drafts and send requests, with your decisions" },
  { table: "scheduled_sends", scope: { kind: "owner", column: "owner_email" }, what: "Emails scheduled to send later (the email itself is sealed)" },
  { table: "zoom_connections", scope: { kind: "owner", column: "owner_email" }, omit: ["access_token", "refresh_token_enc", "lease_until"], what: "Your Zoom connection: which Zoom account (Zoom's tokens are left out)" },
  { table: "retention_rules", scope: { kind: "owner", column: "owner_email" }, what: "Retention rules: which mail is deleted forever once it is old" },
  { table: "agent_proposals", scope: { kind: "owner", column: "owner_email" }, what: "Agent proposals" },
  { table: "agent_proposal_items", scope: { kind: "child", parent: "agent_proposals", fk: "proposal_id", key: "id" }, what: "Items of agent proposals" },
  { table: "autotriage_settings", scope: { kind: "owner", column: "owner_email" }, what: "Auto triage settings" },
  { table: "autotriage_runs", scope: { kind: "owner", column: "owner_email" }, what: "Auto triage runs and their cost" },
  { table: "mail_actions", scope: { kind: "owner", column: "owner_email" }, what: "What you did with your mail (for learning)" },
  { table: "mail_study", scope: { kind: "owner", column: "owner_email" }, what: "The mailbox study's progress" },
  { table: "sender_habits", scope: { kind: "owner", column: "owner_email" }, what: "How you deal with each sender" },
  { table: "mail_profile", scope: { kind: "owner", column: "owner_email" }, what: "Your profile and voice" },
  { table: "ai_providers", scope: { kind: "owner", column: "owner_email" }, omit: ["key_enc"], what: "Model connections (keys left out)" },
  { table: "ai_settings", scope: { kind: "owner", column: "owner_email" }, what: "Which model does what" },
  { table: "ai_jobs", scope: { kind: "owner", column: "owner_email" }, what: "AI jobs for your workers" },
  { table: "model_calls", scope: { kind: "owner", column: "owner_email" }, what: "Model calls: which model, tokens, cost and time (no mail)" },
  { table: "ai_draft_receipts", scope: { kind: "owner", column: "owner_email" }, what: "AI draft saves and sends, with hashed draft identifiers and no email content" },
  { table: "skill_outcomes", scope: { kind: "owner", column: "owner_email" }, what: "AI runs and what you did with their results (counts, no mail)" },
  { table: "sent_vectors", scope: { kind: "owner", column: "owner_email" }, what: "Similarity index of your sent replies: numbers and Gmail message ids, no text" },
  { table: "unsubscribes", scope: { kind: "owner", column: "owner_email" }, what: "Unsubscribes" },
  { table: "reminders", scope: { kind: "owner", column: "owner_email" }, what: "Reminders" },
  { table: "reminder_settings", scope: { kind: "owner", column: "owner_email" }, what: "Reminder settings" },
  { table: "mail_settings", scope: { kind: "owner", column: "owner_email" }, what: "Mail settings" },
  { table: "rate_limits", scope: { kind: "system" }, what: "Rate limit counters (hashed, no addresses)" },
  { table: "scheduled_runs", scope: { kind: "system" }, what: "Runs of the scheduled tasks (counts only)" },
  { table: "gmail_watches", scope: { kind: "inbox", column: "account_email" }, what: "Gmail push: each inbox's watch (topic, history mark, expiry)" },
  { table: "push_queue", scope: { kind: "inbox", column: "account_email" }, what: "Gmail push: inboxes that changed and wait to be read (history marks, no mail)" },
  { table: "audit_events", scope: { kind: "owner", column: "owner_email" }, what: "Activity log: sends, decisions, agents' actions, tokens, keys and settings (who, what, when and ids; no mail)" },
  { table: "ops_alerts", scope: { kind: "system" }, what: "Alerts posted to the operator's webhook (problem names, no personal data)" },
  // Numbered migrations (roadmap F.3), once they exist.
  { table: "schema_migrations", scope: { kind: "system" }, what: "Which migrations ran" },
];

const byName = new Map(DATA_TABLES.map((t) => [t.table, t]));
export const dataTable = (name: string) => byName.get(name);

// The tables an owner has rows in: everything but system tables. `extra`: the edition's own tables
// (lib/edition.ts dataTables), owner- or account-scoped like the core's.
export const personalTables = (extra: DataTable[] = []) => [...DATA_TABLES, ...extra].filter((t) => t.scope.kind !== "system");

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Not a table or column name: ${s}`);
  return s;
};

// The condition that picks the owner's rows of `t`. `inboxes` is the parameter holding the inboxes.
// `forDelete`: rows shared by the account only when the owner is alone in it.
export function whereOwner(t: DataTable, inboxes = "$2", forDelete = false): string {
  const s = t.scope;
  switch (s.kind) {
    case "owner":
      return `${ident(s.column)} = $1`;
    case "inbox":
      return s.orNull ? `(${ident(s.column)} = any(${inboxes}::text[]) or (${ident(s.column)} is null and $3::boolean))` : `${ident(s.column)} = any(${inboxes}::text[])`;
    case "child": {
      const parent = byName.get(s.parent);
      if (!parent || parent.scope.kind === "child" || parent.scope.kind === "system") throw new Error(`${t.table}: parent ${s.parent} must be an owned table`);
      return `${ident(s.fk)} in (select ${ident(s.key)} from ${ident(parent.table)} where ${whereOwner(parent, inboxes, forDelete)})`;
    }
    case "account": {
      const own = `${ident(s.column)} = $4`;
      if (!forDelete) return own;
      return `${own} and $3::boolean${s.keep ? ` and ${ident(s.column)} <> '${ident(s.keep)}'` : ""}`;
    }
    case "system":
      return "false";
  }
}

// Every statement takes all four parameters (Postgres wants each one used); the unused ones are
// referenced in a condition that is always true.
const all4 = "($1::text is not null or $2::text[] is not null or $3::boolean is not null or $4::text is not null)";

// The owner's account, for every table that has the column (all but the accounts row's own scope).
const fence = (t: DataTable) => (t.scope.kind === "account" ? "" : ` and account_id = $4`);

export const exportSql = (t: DataTable) => `select * from ${ident(t.table)} where ${whereOwner(t)}${fence(t)} and ${all4}`;
export const deleteSql = (t: DataTable) => `delete from ${ident(t.table)} where ${whereOwner(t, "$2", true)}${fence(t)} and ${all4}`;

// Children first, so nothing is left pointing at a deleted row (the foreign keys cascade too).
export function deleteOrder(extra: DataTable[] = []): DataTable[] {
  const own = personalTables(extra);
  return [...own.filter((t) => t.scope.kind === "child"), ...own.filter((t) => t.scope.kind !== "child")];
}

// A row as it goes into the export: secret columns left out, dates as ISO text, JSON as it is.
export function cleanRow(t: DataTable, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (t.omit?.includes(k)) continue;
    out[k] = v instanceof Date ? v.toISOString() : typeof v === "bigint" ? v.toString() : v;
  }
  return out;
}

// Columns that hold a secret, by name: each must be in its table's `omit` (tested).
export const SECRET_COLUMN = /(_enc|_hash)$|^access_token$|^refresh_token$|^code_challenge$|secret|password/;

// Tables and columns as the schema text declares them (create table and alter table … add column).
export function schemaTables(sql: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const cols = (name: string) => out.get(name) ?? out.set(name, new Set()).get(name)!;
  for (const m of sql.matchAll(/create table (?:if not exists )?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\s*\);/gi)) {
    const set = cols(m[1].toLowerCase());
    for (const line of m[2].split("\n")) {
      const c = line.trim().match(/^([a-z_][a-z0-9_]*)\s+[a-z]/i);
      if (c && !/^(primary|unique|constraint|foreign|check)$/i.test(c[1])) set.add(c[1].toLowerCase());
    }
  }
  for (const m of sql.matchAll(/alter table ([a-z_][a-z0-9_]*) add column (?:if not exists )?([a-z_][a-z0-9_]*)/gi)) cols(m[1].toLowerCase()).add(m[2].toLowerCase());
  return out;
}

// What the export file says about itself.
export const exportNote = (app: string) =>
  `Everything ${app} stores for you, as rows per table. Your mail itself stays in Gmail and isn't included. Secrets are left out: Google's tokens, model keys, and the hashes of access tokens and sign-in codes (see \`omitted\`).`;
