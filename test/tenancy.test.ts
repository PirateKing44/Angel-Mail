import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";
import { DATA_TABLES, dataTable, deleteSql, exportSql, schemaTables } from "../lib/datamap.ts";
import {
  ACCOUNTS_SCHEMA,
  DEFAULT_ACCOUNT,
  F4_TABLES,
  JOIN_SQL,
  MEMBERS_SQL,
  MEMBER_SQL,
  NEW_ACCOUNT_SQL,
  POLICY,
  SYSTEM,
  cleanRole,
  policyRefused,
  roleSetupSql,
  runScoped,
  scopeStatement,
  tenantColumn,
  tenantSql,
  type DbScope,
} from "../lib/tenancy.ts";
import { asSystem, namedScope, withAccount } from "../lib/scope.ts";

const SOURCE = MIGRATIONS.map((m) => m.sql).join("\n");
const isSystem = (t: string) => dataTable(t)?.scope.kind === "system";
const ROLE = "sterling_app";

// Every table the migrations make, but the system ones: the tables that must be held to an account.
const tenantTables = () => [...schemaTables(SOURCE).keys()].filter((t) => !isSystem(t));

test("every table in the migrations has account_id and an account policy, unless lib/datamap.ts marks it system", () => {
  const schema = schemaTables(SOURCE);
  const missing: string[] = [];
  for (const t of tenantTables()) {
    const col = tenantColumn(t);
    if (!schema.get(t)!.has(col)) missing.push(`${t}: no ${col} column`);
    if (!new RegExp(`alter table ${t} enable row level security`).test(SOURCE)) missing.push(`${t}: row level security not enabled`);
    if (!new RegExp(`create policy ${POLICY} on ${t} using`).test(SOURCE)) missing.push(`${t}: no ${POLICY} policy`);
  }
  assert.deepEqual(missing, [], `Give these tables tenantSql() (lib/tenancy.ts) in the migration that creates them, or mark them system in lib/datamap.ts:\n${missing.join("\n")}`);
  assert.ok(tenantTables().length >= 30, "the schema scan found too few tables");
  // Only the tables that hold no one's data are system.
  assert.deepEqual(DATA_TABLES.filter((t) => t.scope.kind === "system").map((t) => t.table).sort(), ["oauth_clients", "ops_alerts", "rate_limits", "scheduled_runs", "schema_migrations", "used_nonces"]);
});

test("on a migrated database every data table has the column, row level security on and the policy", async () => {
  const pg = new PGlite();
  await migrate(pg);
  const rls = new Map((await pg.query<{ relname: string; relrowsecurity: boolean }>("select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace")).rows.map((r) => [r.relname, r.relrowsecurity]));
  const policies = new Set((await pg.query<{ tablename: string }>(`select tablename from pg_policies where policyname = '${POLICY}'`)).rows.map((r) => r.tablename));
  const cols = new Set((await pg.query<{ k: string }>("select table_name || '.' || column_name as k from information_schema.columns where table_schema = 'public'")).rows.map((r) => r.k));
  const tables = [...rls.keys()];
  assert.ok(tables.length >= 33);
  for (const t of tables) {
    if (isSystem(t)) {
      assert.equal(rls.get(t), false, `${t} is system and needs no policy`);
      continue;
    }
    assert.ok(dataTable(t), `${t} is not in lib/datamap.ts`);
    assert.ok(cols.has(`${t}.${tenantColumn(t)}`), `${t} has no ${tenantColumn(t)}`);
    assert.equal(rls.get(t), true, `${t}: row level security is off`);
    assert.ok(policies.has(t), `${t} has no policy`);
  }
});

test("the migration is safe on a live database: existing rows join the one account, owners become members", async () => {
  const pg = new PGlite();
  await migrate(pg, MIGRATIONS.slice(0, 6));
  await pg.query("insert into account_links (owner_email, account_email) values ('a@x.com', 'side@x.com')");
  await pg.query("insert into api_tokens (id, owner_email, label, token_hash) values ('t1', 'b@x.com', 'x', 'h')");
  await pg.query("insert into snippets (id, name) values ('s1', 'Hi')");
  await pg.query("insert into tracked_messages (id) values ('tm1')");
  await pg.query("insert into open_events (tracked_id, device, client) values ('tm1', 'mac', 'mail')");
  assert.deepEqual((await migrate(pg, MIGRATIONS.slice(0, 7))).applied, ["0007_accounts_rls"]);
  for (const t of ["account_links", "api_tokens", "snippets", "tracked_messages", "open_events"]) {
    assert.deepEqual((await pg.query<{ account_id: string }>(`select distinct account_id from ${t}`)).rows, [{ account_id: DEFAULT_ACCOUNT }], t);
  }
  assert.deepEqual((await pg.query("select id from accounts")).rows, [{ id: DEFAULT_ACCOUNT }]);
  assert.deepEqual((await pg.query<{ owner_email: string }>("select owner_email, account_id from account_members order by owner_email")).rows, [
    { owner_email: "a@x.com", account_id: DEFAULT_ACCOUNT },
    { owner_email: "b@x.com", account_id: DEFAULT_ACCOUNT },
  ]);
  // Single mode afterwards: nothing set, nothing changes. New rows get the one account; every row reads.
  await pg.query("insert into snippets (id, name) values ('s2', 'Bye')");
  assert.deepEqual((await pg.query("select id, account_id from snippets order by id")).rows, [
    { id: "s1", account_id: DEFAULT_ACCOUNT },
    { id: "s2", account_id: DEFAULT_ACCOUNT },
  ]);
});

test("scopeStatement: the account or the system marker, and the role, for this transaction only", () => {
  assert.deepEqual(scopeStatement({ account: "acct_a" }, null), { text: "select set_config('app.account_id', $1, true)", params: ["acct_a"] });
  assert.deepEqual(scopeStatement({ system: "cron" }, ROLE), { text: "select set_config('app.account_id', $1, true), set_config('role', $2, true)", params: [SYSTEM, ROLE] });
  assert.throws(() => scopeStatement({ account: "" }, null));
  assert.throws(() => scopeStatement({ account: SYSTEM }, null));
  assert.throws(() => scopeStatement({ account: "a" }, "bad role; drop"));
  assert.equal(cleanRole("sterling_app"), "sterling_app");
  assert.equal(cleanRole("Robert'); drop"), null);
  assert.equal(cleanRole(7), null);
  assert.match(tenantSql("snippets"), /add column if not exists account_id text not null default 'default'/);
  assert.throws(() => tenantSql("x; drop table y"));
});

// A migrated database with the role made as docs/REFERENCE.md says, and a run() per scope as lib/db.ts does
// it in multi mode.
async function multi() {
  const pg = new PGlite();
  await migrate(pg);
  await pg.exec(roleSetupSql(ROLE, "postgres"));
  const run = (scope: DbScope, text: string, params: unknown[] = []) => runScoped(pg, scope, ROLE, text, params).then((r) => r.rows as Record<string, unknown>[]);
  const A = { account: "acct_a" };
  const B = { account: "acct_b" };
  const SYS = { system: "test" };
  for (const [o, a] of [["a@x.com", "acct_a"], ["b@x.com", "acct_b"]]) {
    await run(SYS, "insert into accounts (id) values ($1)", [a]);
    await run(SYS, JOIN_SQL, [o, a]);
  }
  return { pg, run, A, B, SYS };
}

test("multi mode: an account sees and changes only its own rows, under a role without bypass", async () => {
  const { pg, run, A, B, SYS } = await multi();
  // Writes take the account from the setting.
  await run(A, "insert into snippets (id, name) values ('sa', 'A')");
  await run(B, "insert into snippets (id, name) values ('sb', 'B')");
  await run(A, "insert into reminder_settings (owner_email, settings) values ('a@x.com', '{}')");
  assert.deepEqual(await run(A, "select id, account_id from snippets"), [{ id: "sa", account_id: "acct_a" }]);
  assert.deepEqual(await run(B, "select id, account_id from snippets"), [{ id: "sb", account_id: "acct_b" }]);
  // A can't read, change or delete B's rows, nor write a row into B.
  assert.deepEqual(await run(A, "select * from snippets where id = 'sb'"), []);
  assert.deepEqual(await run(A, "update snippets set name = 'mine' where id = 'sb' returning id"), []);
  assert.deepEqual(await run(A, "delete from snippets where id = 'sb' returning id"), []);
  await assert.rejects(run(A, "insert into snippets (id, name, account_id) values ('sx', 'X', 'acct_b')"), /row-level security/);
  await assert.rejects(run(A, "update snippets set account_id = 'acct_b' where id = 'sa'"), /row-level security/);
  // An upsert can't take over B's row through the conflict.
  await assert.rejects(run(A, "insert into snippets (id, name) values ('sb', 'A') on conflict (id) do update set name = excluded.name"), /row-level security/);
  // Children too, and joins only see the account's side.
  await run(A, "insert into tracked_messages (id) values ('ta')");
  await run(B, "insert into tracked_messages (id) values ('tb')");
  await run(B, "insert into open_events (tracked_id, device, client) values ('tb', 'mac', 'mail')");
  assert.deepEqual(await run(A, "select count(*)::int as n from open_events"), [{ n: 0 }]);
  // The accounts table and memberships are held the same way.
  assert.deepEqual(await run(A, "select id from accounts"), [{ id: "acct_a" }]);
  assert.deepEqual(await run(A, MEMBERS_SQL, ["acct_b"]), [{ n: 0 }]);
  // The system scope sees everything, and a row it adds must name its account.
  assert.equal((await run(SYS, "select id from snippets order by id")).length, 2);
  await assert.rejects(run(SYS, "insert into snippets (id, name) values ('sy', 'Y')"), /null value in column "account_id"/);
  await run(SYS, "insert into snippets (id, name, account_id) values ('sy', 'Y', 'acct_b')");
  assert.deepEqual((await run(B, "select id from snippets order by id")).map((r) => r.id), ["sb", "sy"]);
  // Unset (single mode never sets it), even under the role: everything, as before.
  await pg.exec(`set role ${ROLE}`);
  assert.equal((await pg.query("select id from snippets")).rows.length, 3);
  await pg.exec("reset role");
  // The setting ends with its transaction.
  assert.deepEqual((await pg.query<{ v: string | null }>("select current_setting('app.account_id', true) as v")).rows, [{ v: "" }]);
});

test("multi mode: the first sign-in makes an account and joins it, once", async () => {
  const { run, SYS } = await multi();
  const made = await run(SYS, NEW_ACCOUNT_SQL, ["c@x.com", "acct_c"]);
  assert.deepEqual(made, [{ account_id: "acct_c" }]);
  // Again (another sign-in): the same account, no second one.
  assert.deepEqual(await run(SYS, NEW_ACCOUNT_SQL, ["c@x.com", "acct_c2"]), [{ account_id: "acct_c" }]);
  assert.deepEqual(await run(SYS, MEMBER_SQL, ["c@x.com"]), [{ account_id: "acct_c" }]);
  assert.deepEqual((await run(SYS, "select id from accounts where id like 'acct_c%'")).map((r) => r.id), ["acct_c"]);
  assert.deepEqual(await run({ account: "acct_c" }, MEMBERS_SQL, ["acct_c"]), [{ n: 1 }]);
});

test("export and delete keep to the owner's account", async () => {
  const { run, A, B, SYS } = await multi();
  await run(A, "insert into snippets (id, name) values ('sa', 'A')");
  await run(B, "insert into snippets (id, name) values ('sb', 'B')");
  // A row of B's with A's address in it (a mailbox both linked) stays B's.
  await run(A, "insert into account_links (owner_email, account_email) values ('a@x.com', 'shared@x.com')");
  await run(B, "insert into account_links (owner_email, account_email) values ('a@x.com', 'other@x.com')");
  const sn = dataTable("snippets")!;
  const links = dataTable("account_links")!;
  const acc = dataTable("accounts")!;
  const args = (alone: boolean) => ["a@x.com", ["a@x.com", "shared@x.com"], alone, "acct_a"];
  // As the system sees it (no policy help), the statements alone pick only acct_a's rows.
  assert.deepEqual((await run(SYS, exportSql(sn), args(false))).map((r) => r.id), ["sa"]);
  assert.equal((await run(SYS, exportSql(links), args(false))).length, 1);
  assert.deepEqual((await run(SYS, exportSql(acc), args(false))).map((r) => r.id), ["acct_a"]);
  await run(SYS, deleteSql(links), args(true));
  await run(SYS, deleteSql(sn), args(false));
  assert.equal((await run(SYS, "select * from snippets where id = 'sa'")).length, 1, "shared rows stay while others share the account");
  await run(SYS, deleteSql(sn), args(true));
  await run(SYS, deleteSql(acc), args(true));
  assert.deepEqual((await run(SYS, "select id from snippets order by id")).map((r) => r.id), ["sb"]);
  assert.deepEqual((await run(SYS, "select account_id from account_links")).map((r) => r.account_id), ["acct_b"]);
  assert.deepEqual((await run(SYS, "select id from accounts order by id")).map((r) => r.id), ["acct_b", DEFAULT_ACCOUNT]);
  // The one account of a single-account copy is never deleted.
  await run(SYS, deleteSql(acc), ["a@x.com", [], true, DEFAULT_ACCOUNT]);
  assert.ok((await run(SYS, "select id from accounts")).some((r) => r.id === DEFAULT_ACCOUNT));
});

test("the scope rides along async calls and nests", async () => {
  assert.equal(namedScope(), undefined);
  await withAccount("acct_a", async () => {
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(namedScope(), { account: "acct_a" });
    await asSystem("lookup", async () => assert.deepEqual(namedScope(), { system: "lookup" }));
    assert.deepEqual(namedScope(), { account: "acct_a" });
  });
  const both = await Promise.all([withAccount("x", async () => namedScope()), withAccount("y", async () => (await Promise.resolve(), namedScope()))]);
  assert.deepEqual(both, [{ account: "x" }, { account: "y" }]);
  assert.equal(namedScope(), undefined);
});

test("migration 6 covers every table of its time", () => {
  for (const t of F4_TABLES) assert.match(ACCOUNTS_SCHEMA, new RegExp(`create policy ${POLICY} on ${t} using`));
  assert.match(ACCOUNTS_SCHEMA, new RegExp(`create policy ${POLICY} on accounts using .*id = `));
});

test("docs/REFERENCE.md's role setup is the one the tests run", async () => {
  const { readFileSync } = await import("node:fs");
  const readme = readFileSync(new URL("../docs/REFERENCE.md", import.meta.url), "utf8");
  for (const line of roleSetupSql(ROLE, "neondb_owner").trim().split("\n")) assert.ok(readme.includes(line), `docs/REFERENCE.md is missing: ${line}`);
});

test("policyRefused: only Postgres's row-level security refusal", () => {
  const refusal = Object.assign(new Error('new row violates row-level security policy (USING expression) for table "google_accounts"'), { code: "42501" });
  assert.equal(policyRefused(refusal), true);
  // The same code for a missing grant is a setup problem, not another account's row.
  assert.equal(policyRefused(Object.assign(new Error("permission denied for table google_accounts"), { code: "42501" })), false);
  assert.equal(policyRefused(Object.assign(new Error("duplicate key value"), { code: "23505" })), false);
  assert.equal(policyRefused(new Error("row-level security")), false);
  assert.equal(policyRefused(null), false);
  assert.equal(policyRefused("42501"), false);
});
