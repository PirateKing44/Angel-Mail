// Accounts and row-level security (roadmap F.4, docs/PRODUCT-PLAN.md 3.1). Every data table carries
// `account_id`: the account (a customer of the cloud; on a self-hosted copy, the one account everyone
// who may sign in shares) its row belongs to. An owner (a Google sign-in) is a member of exactly one
// account (`account_members`). Pure: the SQL is built here and run by lib/db.ts and lib/tenants.ts;
// tested on PGlite (test/tenancy.test.ts), including that every table has the column and the policy.
//
// Two modes, from angel.config.ts `tenancy` (lib/config.ts):
// - "single" (the default; self-host and the owner's own deployment): there is one account, DEFAULT_ACCOUNT. lib/db.ts
//   runs every statement as before and never sets app.account_id, so the policy below lets every row
//   through and new rows get DEFAULT_ACCOUNT from the column default. No extra round trip, no change.
// - "multi" (the cloud, M4): lib/db.ts sends each statement in one transaction with
//   `set_config('app.account_id', <account>, true)` (one round trip), so the column default fills in the
//   request's account and the policy hides and refuses every other account's rows. Work that spans
//   accounts (crons, the scheduler, lookups by token hash) runs with the explicit system scope, SYSTEM
//   ("*"): it sees every row, and a new row it writes must name its account (the default gives null, so
//   a forgotten scope fails on not null instead of landing in the wrong account).
//
// The table owner, superusers and BYPASSRLS roles skip row-level security. The cloud therefore runs
// statements as a role without those (database.appRole, switched to per statement with
// set_config('role', …, true) in the same transaction) while migrations run as the owner. The role is
// made once by hand, never by the app (docs/REFERENCE.md, Accounts and row-level security; roleSetupSql below).

export const TENANCY_MODES = ["single", "multi"] as const;
export type Tenancy = (typeof TENANCY_MODES)[number];

// The one account of a single-account copy, and the account every row from before F.4 belongs to.
export const DEFAULT_ACCOUNT = "default";
// The setting the policies read.
export const ACCOUNT_SETTING = "app.account_id";
// The value of the setting for work that spans accounts (multi mode only).
export const SYSTEM = "*";
export const POLICY = "account_scope";

// Where a statement runs: one account's rows, or every account's (system work).
export type DbScope = { account: string } | { system: string };

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Not a table, column or role name: ${s}`);
  return s;
};

// The request's account, or the system marker, as the setting holds it. `(select …)` makes Postgres
// read it once per statement instead of once per row.
const SETTING = `(select current_setting('${ACCOUNT_SETTING}', true))`;

// Unset (single mode, or a pooled connection between transactions: '') or the system scope: every row.
// Otherwise only the account's rows, for reading and writing alike.
export const policyCheck = (column = "account_id") => `(coalesce(${SETTING}, '') in ('', '${SYSTEM}') or ${ident(column)} = ${SETTING})`;

// What Postgres answers when a write touches a row the account's policy doesn't cover: SQLSTATE 42501
// with "row-level security" in its message (Neon's driver and node-postgres both carry the code). In
// multi mode that means the row belongs to another account, e.g. an inbox another account already has.
export function policyRefused(e: unknown): boolean {
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
  const message = e instanceof Error ? e.message : "";
  return code === "42501" && /row-level security/i.test(message);
}

// The account a new row gets when the statement doesn't name one: the request's, else the one account;
// null (refused by not null) under the system scope. (A default can't hold a subquery.)
export const ACCOUNT_DEFAULT = `nullif(coalesce(nullif(current_setting('${ACCOUNT_SETTING}', true), ''), '${DEFAULT_ACCOUNT}'), '${SYSTEM}')`;

// The column, the default and the policy for one table. Adding the column with a constant default is
// a catalog change only (Postgres 11+): every existing row reads DEFAULT_ACCOUNT without the table being
// rewritten, so it is as fast on a live database with rows as on an empty one. Then the default becomes
// the request's account for new rows. The table's owner is not subject to the policy (no FORCE), so
// a copy that connects as the owner (every single-account copy) reads and writes exactly as before.
// Migration 7 is made from this: changing it changes that migration's checksum (pinned in
// test/migrations.test.ts); a later change is a new function and a new migration.
export function tenantSql(table: string, column = "account_id"): string {
  const t = ident(table);
  const c = ident(column);
  const add = c === "account_id" ? `alter table ${t} add column if not exists account_id text not null default '${DEFAULT_ACCOUNT}';\nalter table ${t} alter column account_id set default ${ACCOUNT_DEFAULT};\n` : "";
  return `${add}alter table ${t} enable row level security;
drop policy if exists ${POLICY} on ${t};
create policy ${POLICY} on ${t} using ${policyCheck(c)} with check ${policyCheck(c)};
`;
}

// Every data table when F.4 landed. Frozen: it is migration 7. A table added later gets tenantSql()
// in the migration that creates it (test/tenancy.test.ts fails until it does, or until lib/datamap.ts
// marks it system).
export const F4_TABLES = [
  "account_members",
  "google_accounts",
  "account_links",
  "snippets",
  "signatures",
  "tracked_messages",
  "open_events",
  "link_clicks",
  "api_tokens",
  "oauth_codes",
  "oauth_tokens",
  "pending_sends",
  "agent_proposals",
  "agent_proposal_items",
  "autotriage_settings",
  "autotriage_runs",
  "mail_actions",
  "mail_study",
  "sender_habits",
  "mail_profile",
  "ai_providers",
  "ai_settings",
  "ai_jobs",
  "model_calls",
  "skill_outcomes",
  "unsubscribes",
  "reminders",
  "reminder_settings",
  "mail_settings",
  "gmail_watches",
  "push_queue",
  "sent_vectors",
] as const;

// The column a table's policy reads: account_id, except the accounts table itself.
export const tenantColumn = (table: string) => (table === "accounts" ? "id" : "account_id");

// Migration 7. `accounts` is the customer (room for the cloud's plan fields later, as columns of their
// own); `account_members` maps a sign-in to its one account. Owners who already have rows join the one
// account, as they share it today.
export const ACCOUNTS_SCHEMA = `
create table if not exists accounts (
  id text primary key,
  name text not null default '',
  created_at timestamptz not null default now()
);
insert into accounts (id) values ('${DEFAULT_ACCOUNT}') on conflict (id) do nothing;

create table if not exists account_members (
  owner_email text primary key,
  role text not null default 'owner',
  joined_at timestamptz not null default now()
);

${tenantSql("accounts", "id")}
${F4_TABLES.map((t) => tenantSql(t)).join("\n")}
create index if not exists account_members_account on account_members (account_id);

insert into account_members (owner_email)
select owner_email from account_links
union select owner_email from api_tokens
union select owner_email from pending_sends
union select owner_email from mail_settings
union select owner_email from reminder_settings
union select owner_email from mail_profile
on conflict (owner_email) do nothing;
`;

// ---- Running a statement in a scope (multi mode) ----

// The statement that goes first in the transaction: the account (or the system marker), and with a
// role, the switch to it, both for this transaction only.
export function scopeStatement(scope: DbScope, role: string | null): { text: string; params: unknown[] } {
  const value = "account" in scope ? scope.account : SYSTEM;
  if ("account" in scope && (!value || value === SYSTEM)) throw new Error("An account scope needs an account id");
  if (!role) return { text: `select set_config('${ACCOUNT_SETTING}', $1, true)`, params: [value] };
  return { text: `select set_config('${ACCOUNT_SETTING}', $1, true), set_config('role', $2, true)`, params: [value, ident(role)] };
}

// The statement and its scope in one transaction on a database that has interactive transactions
// (PGlite). Neon sends the same two statements as one HTTP transaction (lib/db.ts).
export interface ScopedTx {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
export async function runScoped(
  db: { transaction<T>(fn: (tx: ScopedTx) => Promise<T>): Promise<T> },
  scope: DbScope,
  role: string | null,
  text: string,
  params: unknown[],
): Promise<{ rows: unknown[] }> {
  const s = scopeStatement(scope, role);
  return db.transaction(async (tx) => {
    await tx.query(s.text, s.params);
    return tx.query(text, params);
  });
}

// ---- Membership ----

// $1 the owner.
export const MEMBER_SQL = "select account_id from account_members where owner_email = $1";
// $1 the owner, $2 the account. Single mode: everyone joins the one account at sign-in.
export const JOIN_SQL = "insert into account_members (owner_email, account_id) values ($1, $2) on conflict (owner_email) do nothing";
// Multi mode, first sign-in: a new account and its first member, in one statement. $1 the owner, $2 a
// new account id. Returns the owner's account, the new one or one they already had; nothing when another
// sign-in of the same owner won the race (read MEMBER_SQL again). The membership goes first and the
// account row is made only from the one that went in, so sign-ins racing on real Postgres (where the
// loser can't see the winner's uncommitted member) leave no empty account behind.
export const NEW_ACCOUNT_SQL = `with joined as (
    insert into account_members (owner_email, account_id) values ($1, $2) on conflict (owner_email) do nothing returning account_id
  ), made as (
    insert into accounts (id) select account_id from joined returning id
  )
  select account_id from joined
  union all select account_id from account_members where owner_email = $1
  limit 1`;
// $1 the account: how many sign-ins share it.
export const MEMBERS_SQL = "select count(*)::int as n from account_members where account_id = $1";

// ---- The role the cloud runs statements as ----

// What an operator runs once, as the database owner, before switching a copy to multi mode with
// database.appRole (docs/REFERENCE.md). `owner` is the role in DATABASE_URL, which runs the migrations and must be
// allowed to switch to the app role. Never run by the app.
export function roleSetupSql(role: string, owner: string): string {
  const r = ident(role);
  return `create role ${r} nologin nobypassrls;
grant ${r} to ${ident(owner)};
grant usage on schema public to ${r};
grant select, insert, update, delete on all tables in schema public to ${r};
grant usage, select on all sequences in schema public to ${r};
alter default privileges in schema public grant select, insert, update, delete on tables to ${r};
alter default privileges in schema public grant usage, select on sequences to ${r};
`;
}

export function cleanRole(v: unknown): string | null {
  return typeof v === "string" && /^[a-z_][a-z0-9_]{0,62}$/.test(v) ? v : null;
}
