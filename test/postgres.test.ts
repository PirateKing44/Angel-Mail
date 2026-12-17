// The database on real Postgres (roadmap F.3, F.4, F.5, M4.5): migrations, row-level security, the
// audit log, sealed columns and backups, run through node-postgres the way lib/db.ts does with
// DATABASE_DRIVER=pg. Opt-in: skipped unless PG_TEST_URL is set (test/pgtest.ts; CI runs it against a
// postgres:17 service). Everything here is also covered on PGlite; this suite is for where the two
// differ: real concurrent connections, roles and their memberships, and pg_dump / pg_restore.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { BASELINE, LOCK_SQL, MIGRATIONS, checksum, label, migrate, type Migration } from "../lib/migrations.ts";
import { DEFAULT_ACCOUNT, JOIN_SQL, MEMBER_SQL, NEW_ACCOUNT_SQL, POLICY, policyRefused, roleSetupSql, runScoped, tenantColumn, type DbScope } from "../lib/tenancy.ts";
import { dataTable } from "../lib/datamap.ts";
import { INSERT_AUDIT_SQL } from "../lib/audit.ts";
import { CLAIM_SQL, REVISE_SQL } from "../lib/queue.ts";
import { CLAIM_NEXT_SQL } from "../lib/jobs.ts";
import { CLAIM_SLOT_SQL } from "../lib/schedule.ts";
import { HIT_SQL } from "../lib/ratelimit.ts";
import { profileSetSql } from "../lib/habits.ts";
import { encrypt, keyIdOf, keyringFrom } from "../lib/crypt.ts";
import { pendingIn, pendingOut, profileIn, profileOut, rekeyOwner } from "../lib/stored.ts";
// @ts-expect-error plain .mjs script (Node 22 built-ins only), no types
import { backupPostgres } from "../scripts/backup.mjs";
// @ts-expect-error plain .mjs script, no types
import { backupKind, restorePostgres } from "../scripts/restore.mjs";
import { counts, pgCluster, pgSkip, shape, type Cluster, type TestDb } from "./pgtest.ts";

const skip = pgSkip;
let made: Promise<Cluster> | null = null;
const cluster = () => (made ??= pgCluster());
after(async () => {
  if (made) await (await made).end();
});

const ALL = MIGRATIONS.map(label);
const NONE = { applied: [], changed: [], unknown: [] };
const recorded = (t: TestDb) => t.run("select id, name, checksum from schema_migrations order by id");

// A migrated database whose owner has made the app role as docs/REFERENCE.md says, and a run() per scope
// exactly as lib/db.ts does it in multi mode on node-postgres: runScoped over poolTransactions.
async function multi() {
  const c = await cluster();
  const t = await c.database();
  await migrate(t.db);
  const role = c.newRole();
  await t.pool.query(roleSetupSql(role, c.owner));
  const run = (scope: DbScope, text: string, params: unknown[] = []) => runScoped(t.db, scope, role, text, params).then((r) => r.rows as Record<string, unknown>[]);
  const SYS = { system: "test" };
  for (const [o, a] of [["a@x.com", "acct_a"], ["b@x.com", "acct_b"]]) {
    await run(SYS, "insert into accounts (id) values ($1)", [a]);
    await run(SYS, JOIN_SQL, [o, a]);
  }
  return { c, t, role, run, A: { account: "acct_a" }, B: { account: "acct_b" }, SYS };
}

test("every migration applies on a fresh database as a non-superuser owner, once; the schema matches PGlite's", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  assert.deepEqual((await t.run("select rolsuper, rolbypassrls from pg_roles where rolname = current_user"))[0], { rolsuper: false, rolbypassrls: false });
  assert.deepEqual((await migrate(t.db)).applied, ALL);
  assert.deepEqual(await migrate(t.db), NONE);
  assert.deepEqual(await recorded(t), MIGRATIONS.map((m) => ({ id: m.id, name: m.name, checksum: checksum(m.sql) })));

  // Every data table has its column, row-level security and the policy; system ones have none.
  const rls = await t.run("select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace");
  const policies = new Set((await t.run(`select tablename from pg_policies where policyname = '${POLICY}'`)).map((r) => r.tablename));
  assert.ok(rls.length >= 33);
  for (const { relname, relrowsecurity } of rls) {
    const name = String(relname);
    const system = dataTable(name)?.scope.kind === "system";
    assert.equal(relrowsecurity, !system, `${name}: row level security`);
    assert.equal(policies.has(name), !system, `${name}: policy`);
    if (!system) assert.ok((await t.run("select 1 from information_schema.columns where table_name = $1 and column_name = $2", [name, tenantColumn(name)])).length, `${name}: ${tenantColumn(name)}`);
  }

  // The same tables, columns, types, defaults and indexes as the embedded database the tests use.
  const lite = new PGlite();
  await migrate(lite);
  const liteShape = await shape(async (text, params) => (await lite.query<Record<string, unknown>>(text, params)).rows);
  assert.deepEqual(await shape(t.run), liteShape);
  await lite.close();
});

test("two migrate() calls at once on separate connections: the advisory lock makes one wait, each migration runs once", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  // Not idempotent on purpose: a second run would fail on the existing table.
  const list: Migration[] = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: "widgets", sql: "create table widgets (id text primary key); insert into widgets values ('w1');" }];
  // Hold the lock from a third connection, so both callers are really waiting at the same time.
  const holder = await t.pool.connect();
  await holder.query("begin");
  await holder.query(LOCK_SQL);
  const both = Promise.all([migrate(t.db, list), migrate(t.db, list)]);
  let waiting = 0;
  for (let i = 0; i < 50 && waiting < 2; i++) {
    await new Promise((r) => setTimeout(r, 50));
    waiting = Number((await t.run("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'"))[0].n);
  }
  assert.equal(waiting, 2, "both callers wait on the advisory lock");
  await holder.query("commit");
  holder.release();
  const [a, b] = await both;
  assert.deepEqual([...a.applied, ...b.applied].sort(), list.map(label).sort());
  assert.ok(a.applied.length === 0 || b.applied.length === 0, "one caller applied everything, the other found nothing");
  assert.equal((await t.run("select count(*)::int as n from widgets"))[0].n, 1);
  assert.deepEqual((await migrate(t.db, list)).applied, []);
});

test("a failing migration rolls back the whole run, schema included, and the next start applies everything", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  const bad: Migration[] = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: "bad", sql: "alter table no_such_table add column x text;" }];
  await assert.rejects(migrate(t.db, bad), /migration \d+_bad failed: relation "no_such_table" does not exist/);
  assert.deepEqual(await t.run("select tablename from pg_tables where schemaname = 'public'"), []);
  assert.deepEqual((await migrate(t.db)).applied, ALL);
});

test("a database made from the schema before migrations, with rows, adopts them all and keeps its rows", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  // Before migrations every cold start replayed the schema; production has been through that many times.
  await t.pool.query(BASELINE);
  await t.pool.query(BASELINE);
  await t.run("insert into account_links (owner_email, account_email) values ('a@x.com', 'side@x.com')");
  await t.run("insert into api_tokens (id, owner_email, label, token_hash) values ('t1', 'b@x.com', 'Codex', 'h1')");
  await t.run("insert into snippets (id, name, subject) values ('s1', 'Thanks', 'Hi')");
  await t.run("insert into pending_sends (id, owner_email, account_email, payload, kind, status) values ('p1', 'a@x.com', 'a@x.com', '{}', 'draft', 'pending')");
  await t.run("insert into tracked_messages (id) values ('tm1')");
  await t.run("insert into open_events (tracked_id, device, client) values ('tm1', 'mac', 'mail')");
  assert.deepEqual((await migrate(t.db)).applied, ALL);
  for (const tbl of ["account_links", "api_tokens", "snippets", "pending_sends", "tracked_messages", "open_events"]) {
    assert.deepEqual(await t.run(`select distinct account_id from ${tbl}`), [{ account_id: DEFAULT_ACCOUNT }], tbl);
  }
  assert.equal((await t.run("select kind from pending_sends where id = 'p1'"))[0].kind, "draft");
  assert.deepEqual(await t.run("select owner_email, account_id from account_members order by owner_email"), [
    { owner_email: "a@x.com", account_id: DEFAULT_ACCOUNT },
    { owner_email: "b@x.com", account_id: DEFAULT_ACCOUNT },
  ]);
  // It ends up exactly like a database made fresh from the migrations.
  const fresh = await c.database();
  await migrate(fresh.db);
  assert.deepEqual(await shape(t.run), await shape(fresh.run));
  // Single mode afterwards: new rows get the one account.
  await t.run("insert into snippets (id, name) values ('s2', 'Bye')");
  assert.deepEqual(await t.run("select id, account_id from snippets order by id"), [
    { id: "s1", account_id: DEFAULT_ACCOUNT },
    { id: "s2", account_id: DEFAULT_ACCOUNT },
  ]);
});

test("multi mode under docs/REFERENCE.md's role: an account sees and changes only its rows; system and unset see all", { skip }, async () => {
  const { c, t, role, run, A, B, SYS } = await multi();
  assert.deepEqual((await t.run("select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = $1", [role]))[0], { rolsuper: false, rolbypassrls: false, rolcanlogin: false });
  // The statement really runs as the app role, in the account.
  assert.deepEqual(await run(A, "select current_user as u, current_setting('app.account_id', true) as a"), [{ u: role, a: "acct_a" }]);

  await run(A, "insert into snippets (id, name) values ('sa', 'A')");
  await run(B, "insert into snippets (id, name) values ('sb', 'B')");
  assert.deepEqual(await run(A, "select id, account_id from snippets"), [{ id: "sa", account_id: "acct_a" }]);
  assert.deepEqual(await run(B, "select id, account_id from snippets"), [{ id: "sb", account_id: "acct_b" }]);
  assert.deepEqual(await run(A, "select * from snippets where id = 'sb'"), []);
  assert.deepEqual(await run(A, "update snippets set name = 'mine' where id = 'sb' returning id"), []);
  assert.deepEqual(await run(A, "delete from snippets where id = 'sb' returning id"), []);
  await assert.rejects(run(A, "insert into snippets (id, name, account_id) values ('sx', 'X', 'acct_b')"), /row-level security/);
  await assert.rejects(run(A, "update snippets set account_id = 'acct_b' where id = 'sa'"), /row-level security/);
  // The upsert an inbox another account has runs into (lib/google.ts keepTokens): the error policyRefused knows.
  await assert.rejects(run(A, "insert into snippets (id, name) values ('sb', 'A') on conflict (id) do update set name = excluded.name"), (e) => policyRefused(e));
  // A bigserial table: the role may use the sequence; children and joins see only the account's side.
  await run(A, "insert into tracked_messages (id) values ('ta')");
  await run(B, "insert into tracked_messages (id) values ('tb')");
  await run(B, "insert into open_events (tracked_id, device, client) values ('tb', 'mac', 'mail')");
  assert.deepEqual(await run(A, "select count(*)::int as n from open_events"), [{ n: 0 }]);
  assert.deepEqual(await run(B, "select count(*)::int as n from open_events o join tracked_messages m on m.id = o.tracked_id"), [{ n: 1 }]);
  assert.deepEqual(await run(A, "select id from accounts"), [{ id: "acct_a" }]);
  // The role can't take a system table's rows it isn't granted, nor drop the policy.
  await assert.rejects(run(A, "alter table snippets disable row level security"), /must be owner/);

  // The system scope sees everything; a row it adds must name its account.
  assert.equal((await run(SYS, "select id from snippets")).length, 2);
  await assert.rejects(run(SYS, "insert into snippets (id, name) values ('sy', 'Y')"), /null value in column "account_id"/);
  await run(SYS, "insert into snippets (id, name, account_id) values ('sy', 'Y', 'acct_b')");
  assert.deepEqual((await run(B, "select id from snippets order by id")).map((r) => r.id), ["sb", "sy"]);

  // Unset (single mode never sets it), even as the role: every row, as before.
  const one = await t.pool.connect();
  try {
    await one.query(`set role ${role}`);
    assert.equal((await one.query("select id from snippets")).rows.length, 3);
    await one.query("reset role");
  } finally {
    one.release();
  }
  // Pooled connections after scoped statements: the role is the owner again and the setting is gone:
  // '' on a connection that had it in a transaction, null on one that never did (the policy takes both).
  await Promise.all(Array.from({ length: 6 }, () => run(A, "select pg_sleep(0.05)")));
  const after = await Promise.all(Array.from({ length: 6 }, () => t.run("select current_user as u, current_setting('app.account_id', true) as a, (select count(*)::int from snippets) as n")));
  for (const [r] of after) {
    assert.equal(r.u, c.owner);
    assert.ok(r.a === "" || r.a === null, `setting left behind: ${r.a}`);
    assert.equal(r.n, 3);
  }
  assert.ok(after.some(([r]) => r.a === ""), "some connection had run a scoped statement");
});

test("multi mode: first sign-ins of one owner at once end in one membership and one account, no empty ones", { skip }, async () => {
  const { run, SYS } = await multi();
  for (let i = 0; i < 20; i++) {
    const owner = `c${i}@x.com`;
    const got = await Promise.all([0, 1, 2].map((k) => run(SYS, NEW_ACCOUNT_SQL, [owner, `acct_c${i}_${k}`])));
    const member = await run(SYS, MEMBER_SQL, [owner]);
    assert.equal(member.length, 1);
    // The winner gets its account; the others get it too, or nothing and read MEMBER_SQL again (lib/tenants.ts).
    for (const r of got) assert.ok(r.length === 0 || r[0].account_id === member[0].account_id, JSON.stringify(r));
  }
  // Every account made has its member: the racing losers left no account row behind.
  assert.deepEqual(await run(SYS, "select count(*)::int as n from accounts a where a.id like 'acct_c%' and not exists (select 1 from account_members m where m.account_id = a.id)"), [{ n: 0 }]);
  assert.deepEqual(await run(SYS, "select count(*)::int as n from accounts where id like 'acct_c%'"), [{ n: 20 }]);
});

test("the audit log: written in the statement's account or the owner's, never updated, even by its owner", { skip }, async () => {
  const { t, run, A, B, SYS } = await multi();
  await run(A, INSERT_AUDIT_SQL, ["a@x.com", "owner", null, null, "signin", null, null, "{}"]);
  await run(SYS, INSERT_AUDIT_SQL, ["b@x.com", "system", null, null, "send", null, null, JSON.stringify({ recipients: 2 })]);
  assert.deepEqual(await run(SYS, "select owner_email, account_id, details from audit_events order by id"), [
    { owner_email: "a@x.com", account_id: "acct_a", details: {} },
    { owner_email: "b@x.com", account_id: "acct_b", details: { recipients: 2 } },
  ]);
  assert.deepEqual((await run(A, "select action from audit_events")).map((r) => r.action), ["signin"]);
  await assert.rejects(run(A, "update audit_events set action = 'x'"), /append-only/);
  await assert.rejects(run(SYS, "update audit_events set action = 'x'"), /append-only/);
  await assert.rejects(t.run("update audit_events set action = 'x'"), /append-only/);
  // Deleting (the purge, Delete my account) still works, held to the account.
  assert.deepEqual(await run(A, "delete from audit_events where owner_email = 'b@x.com' returning id"), []);
  assert.equal((await run(B, "delete from audit_events returning id")).length, 1);
});

test("the one-statement claims hold with many connections at once (N8): jobs, scheduled slots, rate limits", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  await migrate(t.db);
  const many = <T>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  // Five waiting jobs, twenty workers asking at once: each job goes to one worker.
  for (let i = 0; i < 5; i++) await t.run("insert into ai_jobs (id, owner_email, account_email, skill, input) values ($1, 'alex', 'alex', 'draft', '{}')", [`j${i}`]);
  const got = (await many(20, (i) => t.run(CLAIM_NEXT_SQL, ["alex", `w${i}`, ["draft"]]))).flat().map((r) => r.id);
  assert.equal(got.length, 5);
  assert.equal(new Set(got).size, 5);
  assert.equal((await t.run("select count(distinct worker_id)::int as n from ai_jobs where status = 'running'"))[0].n, 5);
  // One slot of a task, ten runners at once: one runs it.
  const slots = (await many(10, (i) => t.run(CLAIM_SLOT_SQL, ["reminders", "2026-11-01T12:00Z", `r${i}`]))).flat();
  assert.equal(slots.length, 1);
  // A limit of 5 in one window, twenty hits at once: five pass.
  const hits = (await many(20, () => t.run(HIT_SQL, ["b1", 1000, 5]))).flat();
  assert.equal(hits.length, 5);
  assert.deepEqual(await t.run("select hits from rate_limits where bucket = 'b1'"), [{ hits: 5 }]);
});

test("sealed columns round trip through node-postgres: the queue's conditional updates, the profile's per-key upsert, re-keying", { skip }, async () => {
  const c = await cluster();
  const t = await c.database();
  await migrate(t.db);
  const run = t.run;
  const SECRET = "the-purchase-price-is-4.2-million";
  const mail = { to: [{ name: "Jane", email: "jane@client.com" }], cc: [], subject: `Re: ${SECRET}`, html: `<p>Hi Jane, ${SECRET}.</p>` };
  const SESSION = "a-session-secret-of-more-than-32-characters";
  const k1 = randomBytes(32).toString("base64");
  const k2 = randomBytes(32).toString("base64");
  const ring = keyringFrom({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION, ENCRYPTION_KEY: `k1:${k1}` });
  const clear = async (table: string) => {
    for (const r of await run(`select t::text as raw from ${table} t`)) assert.ok(!String(r.raw).includes(SECRET), `${table} holds the sample in the clear`);
  };

  await run(`insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, token_id) values ('p1', 'alex', 'alex', $1::jsonb, 'Claude', 'draft', 'tok')`, [pendingIn.mail(mail, ring)]);
  await run(CLAIM_SQL, ["alex", "p1", "returned", "page", "0", pendingIn.note(`mention ${SECRET}`, ring)]);
  const v2 = { ...mail, html: `<p>Version two, ${SECRET}.</p>` };
  const entry = { version: 1, mail, status: "returned", note: `mention ${SECRET}`, at: 1 };
  await run(REVISE_SQL, ["alex", "p1", "tok", pendingIn.mail(v2, ring), pendingIn.history([entry], ring), null]);
  await clear("pending_sends");
  const [row] = await run("select * from pending_sends where id = 'p1'");
  const o = pendingOut<typeof mail, unknown, typeof entry>(row as never, ring);
  assert.deepEqual(o.mail, v2);
  assert.deepEqual(o.history, [entry]);
  assert.equal(row.version, 2);

  const identity = { summary: `Owner, ${SECRET}` };
  await run(profileSetSql("identity"), ["alex", "alex", profileIn(identity, ring)]);
  await run(profileSetSql("voice"), ["alex", "alex", profileIn({ text: SECRET }, ring)]);
  await clear("mail_profile");
  assert.deepEqual(profileOut((await run("select profile from mail_profile"))[0].profile, ring), { identity, voice: { text: SECRET } });

  await run("insert into google_accounts (email, refresh_token_enc, access_token) values ('alex', $1, 'ya29.plain')", [encrypt("r1", ring)]);
  const both = keyringFrom({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION, ENCRYPTION_KEY: `k2:${k2},k1:${k1}` });
  const r = await rekeyOwner(run, "alex", { ring: both });
  assert.equal(r.done, true);
  assert.ok(r.changed > 0);
  assert.equal((await rekeyOwner(run, "alex", { ring: both })).changed, 0, "twice changes nothing");
  const onlyK2 = keyringFrom({ GOOGLE_CLIENT_ID: "id", ENCRYPTION_KEY: `k2:${k2}` });
  assert.equal(keyIdOf((await run("select refresh_token_enc from google_accounts"))[0].refresh_token_enc), "k2");
  assert.deepEqual(pendingOut<typeof mail, unknown, typeof entry>((await run("select * from pending_sends where id = 'p1'"))[0] as never, onlyK2).mail, v2);
});

test("backup and restore with pg_dump / pg_restore into a second, empty database: rows, policies and the trigger come along", { skip }, async () => {
  const c = await cluster();
  const { t, role, run, A, B, SYS } = await multi();
  await run(A, "insert into snippets (id, name) values ('sa', 'A'), ('sa2', 'A2')");
  await run(B, "insert into snippets (id, name) values ('sb', 'B')");
  await run(A, "insert into tracked_messages (id) values ('ta')");
  await run(A, "insert into open_events (tracked_id, device, client) values ('ta', 'mac', 'mail')");
  await run(SYS, INSERT_AUDIT_SQL, ["a@x.com", "owner", null, null, "signin", null, null, "{}"]);
  const before = await counts(t.run);
  assert.equal(before.snippets, 3);

  const dir = await mkdtemp(join(tmpdir(), "sm-pg-backup-"));
  try {
    const file = await backupPostgres(t.url, dir);
    assert.equal(await backupKind(file), "postgres");
    const into = await c.database();
    await restorePostgres(file, into.url);
    assert.deepEqual(await counts(into.run), before);
    // Again into the same, no longer empty, database: refused, and nothing in it changes.
    await assert.rejects(restorePostgres(file, into.url), /pg_restore exited/);
    assert.deepEqual(await counts(into.run), before);
    // schema_migrations came along: nothing to apply, nothing edited, nothing unknown.
    assert.deepEqual(await migrate(into.db), NONE);
    assert.deepEqual(await shape(into.run), await shape(t.run));
    assert.deepEqual(await into.run("select id, account_id from snippets order by id"), await t.run("select id, account_id from snippets order by id"));
    // The policies and the trigger are in the restored copy too, and the sequence carries on.
    assert.deepEqual(
      (await into.run(`select count(*)::int as n from pg_policies where policyname = '${POLICY}'`))[0],
      (await t.run(`select count(*)::int as n from pg_policies where policyname = '${POLICY}'`))[0],
    );
    await assert.rejects(into.run("update audit_events set action = 'x'"), /append-only/);
    await into.run("insert into open_events (tracked_id, device, client) values ('ta', 'mac', 'mail')");
    assert.equal((await into.run("select count(distinct id)::int as n from open_events"))[0].n, 2);
    // Grants are left out (--no-privileges): the restored copy needs docs/REFERENCE.md's role setup again.
    assert.equal((await into.run("select count(*)::int as n from information_schema.role_table_grants where grantee = $1", [role]))[0].n, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
