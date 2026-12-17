// Database migrations (docs/ROADMAP.md F.3): the schema is an ordered list of numbered migrations,
// each run once per database and recorded in `schema_migrations` (id, name, checksum, applied_at).
// lib/db.ts runs `migrate()` on the first query, inside one transaction that holds a Postgres advisory
// lock, so two functions starting cold at the same moment never run a migration twice. Pure apart from
// `migrate()`, which takes the database as an argument (Neon or PGlite; tested on PGlite).
//
// To change the schema, add a migration at the end of MIGRATIONS:
//   { id: 2, name: "reminders_snooze", sql: `alter table reminders add column if not exists snoozed_at timestamptz;` },
// - Number it one past the last, a short snake_case name. Never edit, renumber or remove one that has
//   been merged: a database that ran it keeps its checksum, and test/migrations.test.ts pins every
//   checksum (add the new one there; the failing test prints it).
// - Write it so it is safe on a live database that already has data: additive, with defaults. Prefer
//   `if not exists` / `if exists` so a half-finished manual fix can't block it.
// - Each migration runs inside the same transaction as the others still pending, so nothing that can't
//   run in a transaction (`create index concurrently`, `vacuum`).
// - The `*_SCHEMA` constants in lib/*.ts are part of the baseline below and stay as they are; a later
//   change to those tables is a new migration here, not an edit there.

import { DRAFT_RECEIPT_SCHEMA } from "./draftreceipt.ts";
import { ZOOM_SCHEMA } from "./zoomauth.ts";
import { createHash } from "node:crypto";
import { QUEUE_COLUMNS } from "./queue.ts";
import { PROPOSAL_SCHEMA } from "./propose.ts";
import { AUTOTRIAGE_SCHEMA } from "./autotriage.ts";
import { HABITS_SCHEMA } from "./habits.ts";
import { OAUTH_SCHEMA } from "./oauth.ts";
import { AI_SCHEMA } from "./ai.ts";
import { VOICE_SCHEMA } from "./voice.ts";
import { JOBS_SCHEMA } from "./jobs.ts";
import { SCHEDULE_SCHEMA } from "./schedule.ts";
import { METER_SCHEMA } from "./skillrun.ts";
import { PUSH_SCHEMA } from "./gmailpush.ts";
import { ACCOUNTS_SCHEMA } from "./tenancy.ts";
import { SENT_VECTORS_SCHEMA } from "./similar.ts";
import { AUDIT_SCHEMA } from "./audit.ts";
import { ALERTS_SCHEMA } from "./alerts.ts";
import { REVIEW_COLUMN, SCHEDULED_SCHEMA } from "./sendlater.ts";
import { RETENTION_SCHEMA } from "./forever.ts";

export type Migration = { id: number; name: string; sql: string };

// Migration 1 is the schema exactly as lib/db.ts applied it on every cold start before migrations,
// in its idempotent `if not exists` form: a database that already has every table (production)
// adopts it with no change, and a fresh one gets the same tables.
export const BASELINE = `
create table if not exists google_accounts (
  email text primary key,
  name text,
  refresh_token_enc text not null,
  access_token text,
  access_expires_at bigint,
  updated_at timestamptz not null default now()
);

create table if not exists snippets (
  id text primary key,
  name text not null,
  subject text not null default '',
  body_html text not null default '',
  source text not null default 'manual',
  sends integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists tracked_messages (
  id text primary key,
  gmail_message_id text,
  gmail_thread_id text,
  subject text not null default '',
  recipients jsonb not null default '[]',
  snippet_ids jsonb not null default '[]',
  sent_at timestamptz not null default now()
);
create index if not exists tracked_messages_gmail on tracked_messages (gmail_message_id);
create index if not exists tracked_messages_thread on tracked_messages (gmail_thread_id);

create table if not exists open_events (
  id bigserial primary key,
  tracked_id text not null references tracked_messages(id) on delete cascade,
  opened_at timestamptz not null default now(),
  device text not null,
  client text not null,
  user_agent text not null default '',
  ip text not null default ''
);
create index if not exists open_events_tracked on open_events (tracked_id, opened_at);

alter table tracked_messages add column if not exists links jsonb not null default '[]';

create table if not exists link_clicks (
  id bigserial primary key,
  tracked_id text not null references tracked_messages(id) on delete cascade,
  link_index integer not null,
  url text not null,
  clicked_at timestamptz not null default now(),
  device text not null,
  client text not null,
  user_agent text not null default '',
  ip text not null default ''
);
create index if not exists link_clicks_tracked on link_clicks (tracked_id, clicked_at);

create table if not exists account_links (
  owner_email text not null,
  account_email text not null,
  position integer not null default 0,
  linked_at timestamptz not null default now(),
  primary key (owner_email, account_email)
);

alter table tracked_messages add column if not exists account_email text;

create table if not exists api_tokens (
  id text primary key,
  owner_email text not null,
  label text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table if not exists pending_sends (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  payload jsonb not null,
  requested_by text not null default '',
  status text not null default 'pending',
  result jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists pending_sends_owner on pending_sends (owner_email, status, created_at);

alter table api_tokens add column if not exists can_send boolean not null default false;

create table if not exists used_nonces (
  nonce text primary key,
  used_at timestamptz not null default now()
);
alter table pending_sends add column if not exists approved_via text;
${QUEUE_COLUMNS}
${PROPOSAL_SCHEMA}
${AUTOTRIAGE_SCHEMA}
${HABITS_SCHEMA}
${OAUTH_SCHEMA}
${AI_SCHEMA}
${VOICE_SCHEMA}
${JOBS_SCHEMA}

create table if not exists unsubscribes (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  thread_id text not null,
  sender_email text not null default '',
  sender_name text not null default '',
  subject text not null default '',
  list_id text not null default '',
  status text not null default 'working',
  method text not null default '',
  url text not null default '',
  detail text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists unsubscribes_owner on unsubscribes (owner_email, status, created_at);
alter table unsubscribes add column if not exists auto_tries integer not null default 0;
alter table unsubscribes add column if not exists auto_at timestamptz;

create table if not exists signatures (
  account_email text primary key,
  html text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists reminders (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  thread_id text not null,
  subject text not null default '',
  recipients jsonb not null default '[]',
  since timestamptz not null default now(),
  remind_at timestamptz,
  condition text not null default 'no_reply',
  auto boolean not null default false,
  status text not null default 'pending',
  detail text not null default '',
  returned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists reminders_due on reminders (status, remind_at);
create index if not exists reminders_thread on reminders (account_email, thread_id, status);
-- Where a returned reminder went (lib/remind.ts returnsTo), and when it left the Follow up folder.
alter table reminders add column if not exists returned_to text not null default 'inbox';
alter table reminders add column if not exists cleared_at timestamptz;

create table if not exists reminder_settings (
  owner_email text primary key,
  settings jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists mail_settings (
  owner_email text primary key,
  settings jsonb not null,
  updated_at timestamptz not null default now()
);
`;

// SEC.3. `refused_at`: when a token's owner was first found removed (lib/tokens.ts expireRemoved). And the
// send requests still open from before agents were kept to drafts they made: some hold a draft the owner
// wrote, and nothing says which, so no agent keeps the right to rewrite them. The owner decides them as ever.
const ISOLATION = `
alter table api_tokens add column if not exists refused_at timestamptz;
update pending_sends set token_id = null where kind = 'send_request' and status in ('pending', 'returned', 'scheduled');
`;

export const MIGRATIONS: Migration[] = [
  { id: 1, name: "baseline", sql: BASELINE },
  // F.6: one row per scheduled task and slot, claimed by the built-in runner (lib/schedule.ts).
  { id: 2, name: "scheduled_runs", sql: SCHEDULE_SCHEMA },
  // Rate limit counters (lib/ratelimit.ts, roadmap F.8): one row per bucket (a limit and a hashed caller).
  {
    id: 3,
    name: "rate_limits",
    sql: `
create table if not exists rate_limits (
  bucket text primary key,
  window_start bigint not null,
  hits integer not null default 0
);
create index if not exists rate_limits_window on rate_limits (window_start);
`,
  },
  // M2.3: metering for every skill run (lib/skillrun.ts): model_calls and skill_outcomes, no mail content.
  { id: 4, name: "skill_metering", sql: METER_SCHEMA },
  // M4.4 Gmail push (lib/gmailpush.ts): each inbox's watch, and one queue row per inbox that changed.
  { id: 5, name: "gmail_push", sql: PUSH_SCHEMA },
  // M2.6: what builds the voice profile per kind of contact (ai_settings.voice_model, off by default),
  // and the similarity index of sent replies (lib/similar.ts): vectors and Gmail ids only.
  { id: 6, name: "voice_bible", sql: `alter table ai_settings add column if not exists voice_model text not null default 'off';\n${SENT_VECTORS_SCHEMA}` },
  // F.4: accounts, account_members, and account_id with a row-level security policy on every data
  // table (lib/tenancy.ts). Existing rows join the one account without a table rewrite. The policy lets
  // everything through until app.account_id is set (multi mode only), and the tables' owner skips it.
  // The cloud's role without bypass is made by hand (docs/REFERENCE.md, Accounts and row-level security).
  { id: 7, name: "accounts_rls", sql: ACCOUNTS_SCHEMA },
  // M4.5: the audit log (lib/audit.ts: append-only, no mail content, an account policy) and the alert
  // check's de-duplication (lib/alerts.ts, a system table).
  { id: 8, name: "audit_log", sql: `${AUDIT_SCHEMA}\n${ALERTS_SCHEMA}` },
  // UI.14 Send later (lib/sendlater.ts): one row per scheduled email, the email sealed, an account policy.
  { id: 9, name: "scheduled_sends", sql: SCHEDULED_SCHEMA },
  // Retention rules (roadmap CL.2, lib/forever.ts): mail the owner chose to delete forever once it is old.
  { id: 10, name: "retention_rules", sql: RETENTION_SCHEMA },
  // Send later on an agent's draft (lib/sendlater.ts): the review queue item a scheduled email settles.
  { id: 11, name: "scheduled_review", sql: REVIEW_COLUMN },
  { id: 12, name: "isolation", sql: ISOLATION },
  // UI.24 Connect Zoom (lib/zoomauth.ts): each person's own Zoom connection, both tokens sealed.
  { id: 13, name: "zoom_connections", sql: ZOOM_SCHEMA },
  { id: 14, name: "ai_draft_receipts", sql: DRAFT_RECEIPT_SCHEMA },
];

export const MIGRATIONS_TABLE = `
create table if not exists schema_migrations (
  id integer primary key,
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now()
);`;

// Held until the transaction ends (commit or rollback), so it can't be left behind by a function that
// dies, and it works through a transaction-mode connection pooler. The number is ours, nothing else's.
export const LOCK_SQL = "select pg_advisory_xact_lock(5317420261101)";
export const APPLIED_SQL = "select id, name, checksum from schema_migrations order by id";
export const RECORD_SQL = "insert into schema_migrations (id, name, checksum) values ($1, $2, $3)";

export const label = (m: Pick<Migration, "id" | "name">) => `${String(m.id).padStart(4, "0")}_${m.name}`;
export const checksum = (sql: string) => createHash("sha256").update(sql).digest("hex");

// The list must number 1, 2, 3, ... with distinct snake_case names; anything else is a mistake that
// would apply migrations in the wrong order on some databases.
export function orderProblem(list: Migration[]): string | null {
  const names = new Set<string>();
  for (const [i, m] of list.entries()) {
    if (m.id !== i + 1) return `migration ${label(m)} is number ${m.id} at position ${i + 1}; number them 1, 2, 3, ... in order`;
    if (!/^[a-z][a-z0-9_]*$/.test(m.name)) return `migration ${label(m)}: the name must be snake_case`;
    if (names.has(m.name)) return `migration ${label(m)}: the name is used twice`;
    if (!m.sql.trim()) return `migration ${label(m)} has no SQL`;
    names.add(m.name);
  }
  return null;
}

// The list as one string of ids and checksums: the dev server compares it to notice a new migration.
export const listSignature = (list: Migration[] = MIGRATIONS) => list.map((m) => `${m.id}:${checksum(m.sql)}`).join(",");

export type AppliedRow = { id: number; name: string; checksum: string };
export type Plan = {
  pending: Migration[];
  // Applied, but the code's SQL differs from what ran: someone edited a merged migration.
  changed: string[];
  // Applied, but not in this code: the database is newer than this deployment (a rollback).
  unknown: string[];
};

export function planMigrations(applied: AppliedRow[], list: Migration[] = MIGRATIONS): Plan {
  const done = new Map(applied.map((r) => [Number(r.id), r]));
  const known = new Set(list.map((m) => m.id));
  return {
    pending: list.filter((m) => !done.has(m.id)),
    changed: list.filter((m) => done.has(m.id) && done.get(m.id)!.checksum !== checksum(m.sql)).map(label),
    unknown: applied.filter((r) => !known.has(Number(r.id))).map((r) => label({ id: Number(r.id), name: r.name })),
  };
}

// What migrate() needs from a database: a transaction with parameterised queries and multi-statement
// SQL. PGlite fits as it is; lib/db.ts wraps one Neon client.
export interface MigrationTx {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  exec(sql: string): Promise<unknown>;
}
export interface MigrationDb {
  transaction<T>(fn: (tx: MigrationTx) => Promise<T>): Promise<T>;
}

// One pooled connection (Neon's Pool, or node-postgres) as a MigrationDb: the advisory lock and every
// statement must be on the same connection, so the transaction holds one client from start to end.
type PoolClientLike = { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>; release(): void };
export function poolTransactions(pool: { connect(): Promise<PoolClientLike> }): MigrationDb {
  return {
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        // With no parameters the driver sends a simple query, which may hold several statements.
        const out = await fn({ query: (text, params = []) => client.query(text, params), exec: (sql) => client.query(sql) });
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

export type MigrateResult = { applied: string[]; changed: string[]; unknown: string[] };

// An edition's own migrations (lib/edition.ts: the cloud package's tables). They run after the core's,
// in the same transaction and under the same lock, numbered 1, 2, 3, ... on their own and recorded in
// `edition_migrations` under their namespace, so the core's list and ledger never change and a copy
// without the edition never gets the table or its migrations. Labels read `cloud:0001_billing`.
export type MigrationSet = { namespace: string; list: Migration[] };

export const EDITION_MIGRATIONS_TABLE = `
create table if not exists edition_migrations (
  namespace text not null,
  id integer not null,
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now(),
  primary key (namespace, id)
);`;
export const EDITION_APPLIED_SQL = "select id, name, checksum from edition_migrations where namespace = $1 order by id";
export const EDITION_RECORD_SQL = "insert into edition_migrations (namespace, id, name, checksum) values ($1, $2, $3, $4)";

export function setProblem(set: MigrationSet): string | null {
  if (!/^[a-z][a-z0-9_]*$/.test(set.namespace) || set.namespace === "core") return `migration namespace "${set.namespace}" must be snake_case and not "core"`;
  const p = orderProblem(set.list);
  return p ? `${set.namespace}: ${p}` : null;
}

// The core's list and every edition set, as one string (the dev server notices a new migration in either).
export const allSignature = (sets: MigrationSet[] = [], list: Migration[] = MIGRATIONS) =>
  [listSignature(list), ...sets.map((s) => `${s.namespace}=${listSignature(s.list)}`)].join(";");

// Applies every pending migration in one transaction under the advisory lock: a second caller waits for
// the lock, then finds nothing pending. A failing migration rolls back all of this run, records nothing,
// and throws.
// The edition sets (`sets`) follow the core list in the same transaction.
export async function migrate(db: MigrationDb, list: Migration[] = MIGRATIONS, sets: MigrationSet[] = []): Promise<MigrateResult> {
  const problem = orderProblem(list) ?? sets.map(setProblem).find(Boolean) ?? null;
  if (problem) throw new Error(problem);
  return db.transaction(async (tx) => {
    await tx.query(LOCK_SQL);
    await tx.exec(MIGRATIONS_TABLE);
    const run = async (m: Migration, name: string, record: () => Promise<unknown>) => {
      try {
        await tx.exec(m.sql);
      } catch (e) {
        throw new Error(`migration ${name} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
      await record();
    };
    const plan = planMigrations((await tx.query(APPLIED_SQL)).rows as AppliedRow[], list);
    for (const m of plan.pending) await run(m, label(m), () => tx.query(RECORD_SQL, [m.id, m.name, checksum(m.sql)]));
    const out: MigrateResult = { applied: plan.pending.map(label), changed: plan.changed, unknown: plan.unknown };
    if (sets.length) await tx.exec(EDITION_MIGRATIONS_TABLE);
    for (const set of sets) {
      const ns = (m: Pick<Migration, "id" | "name">) => `${set.namespace}:${label(m)}`;
      const p = planMigrations((await tx.query(EDITION_APPLIED_SQL, [set.namespace])).rows as AppliedRow[], set.list);
      for (const m of p.pending) await run(m, ns(m), () => tx.query(EDITION_RECORD_SQL, [set.namespace, m.id, m.name, checksum(m.sql)]));
      out.applied.push(...p.pending.map(ns));
      out.changed.push(...p.changed.map((l) => `${set.namespace}:${l}`));
      out.unknown.push(...p.unknown.map((l) => `${set.namespace}:${l}`));
    }
    return out;
  });
}
