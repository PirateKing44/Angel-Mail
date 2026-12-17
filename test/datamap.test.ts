import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DATA_TABLES, SECRET_COLUMN, cleanRow, dataTable, deleteOrder, deleteSql, exportSql, personalTables, schemaTables } from "../lib/datamap.ts";
import { MIGRATIONS } from "../lib/migrations.ts";
import { DEFAULT_ACCOUNT } from "../lib/tenancy.ts";

// The schema is the migrations, in order (lib/migrations.ts).
const SOURCE = MIGRATIONS.map((m) => m.sql).join("\n");
const SCHEMA = schemaTables(SOURCE);

test("every table in the schema is in the data list (export and delete both read it)", () => {
  const listed = new Set(DATA_TABLES.map((t) => t.table));
  const missing = [...SCHEMA.keys()].filter((t) => !listed.has(t));
  assert.deepEqual(missing, [], `Add these tables to DATA_TABLES in lib/datamap.ts: ${missing.join(", ")}`);
  assert.ok(SCHEMA.size >= 25, `found only ${SCHEMA.size} tables; the schema scan is broken`);
});

test("the list has each table once, and children hang off owned tables", () => {
  const names = DATA_TABLES.map((t) => t.table);
  assert.equal(new Set(names).size, names.length);
  for (const t of DATA_TABLES) {
    if (t.scope.kind !== "child") continue;
    const parent = dataTable(t.scope.parent);
    assert.ok(parent, `${t.table}: no parent ${t.scope.parent}`);
    assert.ok(parent.scope.kind !== "system" && parent.scope.kind !== "child", `${t.table}: parent must be owned directly`);
  }
});

test("every secret-looking column is left out of the export", () => {
  for (const t of personalTables()) {
    const cols = SCHEMA.get(t.table);
    if (!cols) continue;
    for (const c of cols) if (SECRET_COLUMN.test(c)) assert.ok(t.omit?.includes(c), `${t.table}.${c} looks like a secret: add it to omit`);
  }
  // The ones that matter most, by name.
  assert.ok(dataTable("google_accounts")!.omit!.includes("refresh_token_enc"));
  assert.ok(dataTable("ai_providers")!.omit!.includes("key_enc"));
  assert.ok(dataTable("api_tokens")!.omit!.includes("token_hash"));
  assert.ok(dataTable("oauth_tokens")!.omit!.includes("token_hash"));
});

test("cleanRow drops omitted columns and makes dates and bigints JSON", () => {
  const r = cleanRow(dataTable("google_accounts")!, { email: "a@x.com", refresh_token_enc: "eyJ…", access_token: "ya29.x", access_expires_at: 5n, updated_at: new Date(0) });
  assert.deepEqual(r, { email: "a@x.com", updated_at: "1970-01-01T00:00:00.000Z" });
});

test("delete runs children before their parents", () => {
  const order = deleteOrder().map((t) => t.table);
  for (const t of DATA_TABLES) if (t.scope.kind === "child") assert.ok(order.indexOf(t.table) < order.indexOf(t.scope.parent), t.table);
  assert.ok(!order.includes("rate_limits") && !order.includes("oauth_clients"));
});

// The real schema, every migration in order, in an embedded Postgres.
async function db() {
  const pg = new PGlite();
  for (const m of MIGRATIONS) await pg.exec(m.sql);
  return pg;
}

// Single mode: everyone shares the one account (lib/tenancy.ts).
const D = DEFAULT_ACCOUNT;
const A = "owner@example.com";
const A2 = "side@example.com"; // linked to A only
const SHARED = "shared@example.com"; // linked to A and to B
const B = "other@example.com";

async function seed(pg: PGlite) {
  for (const e of [A, A2, SHARED, B]) await pg.query("insert into google_accounts (email, name, refresh_token_enc) values ($1, '', 'enc')", [e]);
  for (const [o, a] of [[A, A2], [A, SHARED], [B, SHARED]]) await pg.query("insert into account_links (owner_email, account_email) values ($1, $2)", [o, a]);
  for (const [id, acct] of [["ta", A], ["ta2", A2], ["tb", B], ["told", null]]) {
    await pg.query("insert into tracked_messages (id, account_email) values ($1, $2)", [id, acct]);
    await pg.query("insert into open_events (tracked_id, device, client) values ($1, 'mac', 'mail')", [id]);
  }
  for (const [id, o] of [["tokA", A], ["tokB", B]]) {
    await pg.query("insert into api_tokens (id, owner_email, label, token_hash) values ($1, $2, 'x', $3)", [id, o, `hash-${id}`]);
    await pg.query("insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values ($1, $2, 'access', now())", [`oh-${id}`, id]);
  }
  for (const [id, o] of [["pA", A], ["pB", B]]) {
    await pg.query("insert into agent_proposals (id, owner_email, account_email) values ($1, $2, $2)", [id, o]);
    await pg.query("insert into agent_proposal_items (id, proposal_id, thread_id, action) values ($1, $2, 't', 'archive')", [`i-${id}`, id]);
  }
  for (const o of [A, B]) {
    await pg.query("insert into ai_providers (owner_email, provider, key_enc) values ($1, 'anthropic', 'enc')", [o]);
    await pg.query("insert into mail_profile (owner_email, account_email) values ($1, $1)", [o]);
    await pg.query("insert into signatures (account_email, html) values ($1, 'sig')", [o]);
  }
  await pg.query("insert into signatures (account_email, html) values ($1, 'sig')", [A2]);
  await pg.query("insert into snippets (id, name) values ('s1', 'Hi')");
  await pg.query("insert into rate_limits (bucket, window_start, hits) values ('mcp:x', 0, 1)");
}

const count = async (pg: PGlite, table: string) => Number((await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n);

test("export: only the owner's rows, from every table, with secrets left out", async () => {
  const pg = await db();
  await seed(pg);
  const inboxes = [A, A2, SHARED];
  const got: Record<string, Record<string, unknown>[]> = {};
  for (const t of personalTables()) {
    if (t.table === "schema_migrations") continue;
    got[t.table] = (await pg.query<Record<string, unknown>>(exportSql(t), [A, inboxes, false, D])).rows.map((r) => cleanRow(t, r));
  }
  assert.deepEqual(got.google_accounts.map((r) => r.email).sort(), [A, A2, SHARED].sort());
  assert.ok(got.google_accounts.every((r) => !("refresh_token_enc" in r)));
  assert.deepEqual(got.account_links.length, 2);
  assert.deepEqual(got.tracked_messages.map((r) => r.id).sort(), ["ta", "ta2"]);
  assert.equal(got.open_events.length, 2);
  assert.deepEqual(got.api_tokens.map((r) => r.id), ["tokA"]);
  assert.ok(!("token_hash" in got.api_tokens[0]));
  assert.equal(got.oauth_tokens.length, 1);
  assert.ok(!("token_hash" in got.oauth_tokens[0]));
  assert.deepEqual(got.agent_proposal_items.map((r) => r.id), ["i-pA"]);
  assert.ok(!("key_enc" in got.ai_providers[0]));
  assert.equal(got.snippets.length, 1, "snippets are the account's, so every member's export has them");
  assert.deepEqual(got.accounts.map((r) => r.id), [D]);
  assert.ok(!("rate_limits" in got));
  // The account is A's alone: pre-inbox tracked sends come along.
  const old = (await pg.query<{ id: string }>(exportSql(dataTable("tracked_messages")!), [A, inboxes, true, D])).rows.map((r) => r.id).sort();
  assert.deepEqual(old, ["ta", "ta2", "told"]);
});

test("delete: every row of the owner goes, the other owner's and shared inboxes stay", async () => {
  const pg = await db();
  await seed(pg);
  const exclusive = [A, A2]; // SHARED is linked by B too
  for (const t of deleteOrder()) {
    if (t.table === "schema_migrations") continue;
    await pg.query(deleteSql(t), [A, exclusive, false, D]);
  }
  assert.deepEqual((await pg.query<{ email: string }>("select email from google_accounts order by email")).rows.map((r) => r.email), [B, SHARED].sort());
  assert.deepEqual((await pg.query<{ owner_email: string }>("select owner_email from account_links")).rows.map((r) => r.owner_email), [B]);
  assert.deepEqual((await pg.query<{ id: string }>("select id from tracked_messages order by id")).rows.map((r) => r.id), ["tb", "told"]);
  assert.equal(await count(pg, "open_events"), 2);
  assert.deepEqual((await pg.query<{ id: string }>("select id from api_tokens")).rows.map((r) => r.id), ["tokB"]);
  assert.equal(await count(pg, "oauth_tokens"), 1);
  assert.equal(await count(pg, "agent_proposals"), 1);
  assert.equal(await count(pg, "agent_proposal_items"), 1);
  assert.deepEqual((await pg.query<{ owner_email: string }>("select owner_email from ai_providers")).rows.map((r) => r.owner_email), [B]);
  assert.deepEqual((await pg.query<{ account_email: string }>("select account_email from signatures")).rows.map((r) => r.account_email), [B]);
  assert.equal(await count(pg, "snippets"), 1);
  assert.equal(await count(pg, "rate_limits"), 1, "system tables are left alone");
});

test("delete when the copy is the owner's alone takes the whole-copy tables too", async () => {
  const pg = await db();
  await seed(pg);
  for (const t of deleteOrder()) {
    if (t.table === "schema_migrations") continue;
    await pg.query(deleteSql(t), [A, [A, A2], true, D]);
  }
  assert.equal(await count(pg, "snippets"), 0);
  assert.deepEqual((await pg.query<{ id: string }>("select id from tracked_messages")).rows.map((r) => r.id), ["tb"]);
});
