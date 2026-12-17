import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { BASELINE, MIGRATIONS, checksum, label, listSignature, migrate, orderProblem, planMigrations, poolTransactions, type Migration } from "../lib/migrations.ts";

// Every merged migration's checksum. A database that ran one keeps that checksum, so a merged migration
// is never edited: change the schema with a new migration and add its checksum here.
const SHIPPED: Record<number, string> = {
  1: "be022bf8125ef9148a2294eb801620293062048c79b38252f066ef40276440d0",
  2: "cce52485f83caabad05bdca58f147918c5dbc9420144dbc2288b96fe208657c8",
  3: "94b1249a6498fac16c5f826f27e20dae0b1b4ea3eba79c6c0bdcec9f2927029b",
  4: "93e9a2a32e7e130e8b32e4ea965050bb2a5fb9773100b9cfc829de3a04e586c0",
  5: "385d2aba4602d63072c6c45b56018bfa851407003716aa82eb2bb379f48eb06f",
  6: "968aa547b0715fae3ab9a5de1a17d6f04dfa85c4213a8bc0eaeea040722ea586",
  7: "fb18adcd3ee00ffde234fd6b310bc0000036b7d79cfa99b546e819116ac79a28",
  8: "f7405b01ebf404532496946586c94902c5d86e82368d200a790f28a976822926",
  9: "dbd0bd33567afac8579a46271a8d319fee3d145fbe5b0e72ed7a68e1fcab0b96",
  10: "5e78696af3c829496c4ac8aa3b18ed99cc118fb9d1d794c3bf5b472679fd5ba1",
  11: "3050e80d399886b74332943e4beec8f8d23747ff1ff75241a0f3d6c3d1bcc0aa",
  12: "d86b698351cf5ff464f1cc5c7ce9b96173ad8ef66adb00fce64aa6d7ee3b24c4",
  13: "c43a0bd515c93244ebb3f3609a3737c7a56b05f42759adedebaea5982ddc7ec3",
  14: "ff1ef397d5b54c7daed5c08341da0163cc8262da7de6c53c2b79dfff9a69402b",
};

const extra = (id: number, name: string, sql: string): Migration => ({ id, name, sql });
// The tests below are about how migrations run, so they use the baseline alone; the full list is
// checked by the checksum test and "every migration applies on a fresh database".
const BASE = MIGRATIONS.slice(0, 1);

// The tables as a database holds them: columns with types, defaults and nulls, and every index.
async function shape(pg: PGlite) {
  const cols = await pg.query<Record<string, string>>(
    `select table_name, column_name, data_type, column_default, is_nullable from information_schema.columns
     where table_schema = 'public' and table_name <> 'schema_migrations' order by table_name, column_name`,
  );
  const idx = await pg.query<Record<string, string>>(
    `select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename <> 'schema_migrations' order by indexname`,
  );
  return { cols: cols.rows, idx: idx.rows };
}

const recorded = (pg: PGlite) => pg.query<{ id: number; name: string; checksum: string }>("select id, name, checksum from schema_migrations order by id").then((r) => r.rows);

test("migrations are numbered 1, 2, 3, ... with distinct snake_case names", () => {
  assert.equal(orderProblem(MIGRATIONS), null);
  assert.equal(MIGRATIONS[0].name, "baseline");
  const one = MIGRATIONS[0];
  assert.match(orderProblem([one, extra(3, "skipped", "select 1")])!, /0003_skipped is number 3 at position 2/);
  assert.match(orderProblem([extra(2, "first", "select 1"), one])!, /number them 1, 2, 3/);
  assert.match(orderProblem([one, extra(2, "baseline", "select 1")])!, /used twice/);
  assert.match(orderProblem([one, extra(2, "Add-Thing", "select 1")])!, /snake_case/);
  assert.match(orderProblem([one, extra(2, "empty", "  ")])!, /no SQL/);
  assert.equal(label(extra(12, "x", "")), "0012_x");
});

test("no merged migration has been edited, and every migration's checksum is pinned", () => {
  for (const m of MIGRATIONS) {
    const sum = checksum(m.sql);
    assert.ok(SHIPPED[m.id], `pin the new migration in test/migrations.test.ts SHIPPED: ${m.id}: "${sum}"`);
    assert.equal(sum, SHIPPED[m.id], `migration ${label(m)} was edited after it was merged; revert it and add a new migration instead`);
  }
  assert.equal(Object.keys(SHIPPED).length, MIGRATIONS.length, "a pinned migration was removed from MIGRATIONS");
});

test("planMigrations: pending, edited and unknown", () => {
  const list = [...BASE, extra(2, "two", "select 2")];
  assert.deepEqual(planMigrations([], list).pending.map(label), ["0001_baseline", "0002_two"]);
  const base = { id: 1, name: "baseline", checksum: checksum(BASELINE) };
  assert.deepEqual(planMigrations([base], list), { pending: [list[1]], changed: [], unknown: [] });
  const p = planMigrations([{ ...base, checksum: "old" }, { id: 7, name: "later", checksum: "x" }], list);
  assert.deepEqual(p.changed, ["0001_baseline"]);
  assert.deepEqual(p.unknown, ["0007_later"]);
  assert.notEqual(listSignature(list), listSignature(BASE));
});

test("a fresh database gets the baseline once; running again is a no-op", async () => {
  const pg = new PGlite();
  assert.deepEqual(await migrate(pg, BASE), { applied: ["0001_baseline"], changed: [], unknown: [] });
  const before = await shape(pg);
  assert.ok(before.cols.some((c) => c.table_name === "pending_sends" && c.column_name === "kind"));
  assert.ok(before.cols.some((c) => c.table_name === "ai_jobs"));
  assert.deepEqual(await migrate(pg, BASE), { applied: [], changed: [], unknown: [] });
  assert.deepEqual(await shape(pg), before);
  assert.deepEqual(await recorded(pg), [{ id: 1, name: "baseline", checksum: SHIPPED[1] }]);
});

test("a database that already has the old schema adopts the baseline with no change and keeps its rows", async () => {
  // Before migrations, every cold start replayed the schema; production has been through that many times.
  const old = new PGlite();
  await old.exec(BASELINE);
  await old.exec(BASELINE);
  await old.query("insert into snippets (id, name, subject) values ('s1', 'Thanks', 'Hi')");
  await old.query(
    "insert into pending_sends (id, owner_email, account_email, payload, kind, status) values ('p1', 'owner@example.com', 'inbox@example.com', '{}', 'draft', 'pending')",
  );
  const before = await shape(old);
  assert.deepEqual((await migrate(old, BASE)).applied, ["0001_baseline"]);
  assert.deepEqual(await shape(old), before);
  assert.equal((await old.query<{ n: number }>("select count(*)::int as n from snippets")).rows[0].n, 1);
  assert.equal((await old.query<{ kind: string }>("select kind from pending_sends where id = 'p1'")).rows[0].kind, "draft");

  // And it ends up exactly like a database made fresh from the migrations.
  const fresh = new PGlite();
  await migrate(fresh, BASE);
  assert.deepEqual(await shape(fresh), before);
});

test("a later migration runs once, even when two callers start at the same moment", async () => {
  const pg = new PGlite();
  await migrate(pg, BASE);
  // Not idempotent on purpose: a second run would fail on the existing table.
  const list = [...BASE, extra(2, "widgets", "create table widgets (id text primary key); insert into widgets values ('w1');")];
  const [a, b] = await Promise.all([migrate(pg, list), migrate(pg, list)]);
  assert.deepEqual([...a.applied, ...b.applied], ["0002_widgets"]);
  assert.equal((await pg.query("select * from widgets")).rows.length, 1);
  assert.deepEqual((await recorded(pg)).map(label), ["0001_baseline", "0002_widgets"]);
  assert.deepEqual((await migrate(pg, list)).applied, []);
});

test("a failing migration rolls back the whole run and records nothing", async () => {
  const pg = new PGlite();
  const list = [...BASE, extra(2, "good", "create table good_one (id text);"), extra(3, "bad", "alter table no_such_table add column x text;")];
  await assert.rejects(migrate(pg, list), /migration 0003_bad failed/);
  const tables = await pg.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('good_one', 'snippets')");
  assert.equal(tables.rows[0].n, 0);
  // The lock went with the transaction: fixing the list lets the next start apply everything.
  assert.deepEqual((await migrate(pg, list.slice(0, 2))).applied, ["0001_baseline", "0002_good"]);
});

test("an edited or unknown migration is reported and never run again", async () => {
  const pg = new PGlite();
  await migrate(pg, BASE);
  await pg.query("update schema_migrations set checksum = 'edited' where id = 1");
  await pg.query("insert into schema_migrations (id, name, checksum) values (2, 'from_newer_code', 'x')");
  assert.deepEqual(await migrate(pg, BASE), { applied: [], changed: ["0001_baseline"], unknown: ["0002_from_newer_code"] });
});

test("an out-of-order list is refused before it touches the database", async () => {
  const pg = new PGlite();
  await assert.rejects(migrate(pg, [extra(2, "two", "select 1")]), /number them 1, 2, 3/);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_name = 'schema_migrations'")).rows[0].n, 0);
});

// Neon's Pool, played by a PGlite behind a client that logs what it is sent.
function fakePool(pg: PGlite) {
  const log: string[] = [];
  const pool = {
    connect: async () => ({
      query: async (text: string, params?: unknown[]) => {
        log.push(text.trim().split(/\s+/).slice(0, 3).join(" "));
        if (params === undefined) return { rows: (await pg.exec(text)).at(-1)?.rows ?? [] };
        return { rows: (await pg.query(text, params)).rows };
      },
      release: () => void log.push("release"),
    }),
  };
  return { pool, log };
}

test("on a pool, one client holds the lock and the transaction, and is released", async () => {
  const pg = new PGlite();
  const { pool, log } = fakePool(pg);
  assert.deepEqual((await migrate(poolTransactions(pool), BASE)).applied, ["0001_baseline"]);
  assert.equal(log[0], "begin");
  assert.equal(log[1], "select pg_advisory_xact_lock(5317420261101)");
  assert.deepEqual(log.slice(-2), ["commit", "release"]);
  assert.deepEqual((await recorded(pg)).map(label), ["0001_baseline"]);

  log.length = 0;
  const bad = [...BASE, extra(2, "bad", "alter table no_such_table add column x text;")];
  await assert.rejects(migrate(poolTransactions(pool), bad), /0002_bad failed/);
  assert.deepEqual(log.slice(-2), ["rollback", "release"]);
  assert.deepEqual((await recorded(pg)).map(label), ["0001_baseline"]);
});

test("every migration applies on a fresh database, once", async () => {
  const pg = new PGlite();
  assert.deepEqual((await migrate(pg)).applied, MIGRATIONS.map(label));
  assert.deepEqual(await migrate(pg), { applied: [], changed: [], unknown: [] });
  assert.deepEqual((await recorded(pg)).map((r) => r.checksum), MIGRATIONS.map((m) => SHIPPED[m.id]));
  assert.deepEqual((await recorded(pg)).map(label), MIGRATIONS.map(label));
});
