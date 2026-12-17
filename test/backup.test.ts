import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";
import { INSERT_AUDIT_SQL } from "../lib/audit.ts";
// @ts-expect-error plain .mjs script (Node 22 built-ins only), no types
import { backupPglite, pgDumpArgs, pgEnv, sourceOf, stamp } from "../scripts/backup.mjs";
// @ts-expect-error plain .mjs script, no types
import { backupKind, pgRestoreArgs, restorePglite } from "../scripts/restore.mjs";

// Every table's row count, so a restore can be compared with what was backed up.
async function counts(pg: PGlite): Promise<Record<string, number>> {
  const tables = (await pg.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.t);
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = (await pg.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n;
  return out;
}

test("restore round trip on the embedded database: back up, restore into a new folder, migrations see it as up to date, rows match", async () => {
  const root = await mkdtemp(join(tmpdir(), "sm-backup-"));
  try {
    const live = join(root, "db");
    const pg = new PGlite(live);
    await migrate(pg, MIGRATIONS);
    await pg.query("insert into account_links (owner_email, account_email) values ('o@x.com', 'side@x.com')");
    await pg.query("insert into snippets (id, name) values ('s1', 'Hi'), ('s2', 'Bye')");
    await pg.query("insert into api_tokens (id, owner_email, label, token_hash) values ('t1', 'o@x.com', 'Codex', 'h1')");
    await pg.query(INSERT_AUDIT_SQL, ["o@x.com", "owner", null, null, "signin", null, null, "{}"]);
    const before = await counts(pg);
    assert.equal(before.snippets, 2);
    assert.equal(before.audit_events, 1);
    await pg.close();

    const backup = await backupPglite(live, join(root, "backups"), new Date("2026-11-01T14:30:05.123Z"));
    assert.match(backup, /pglite-2026-11-01T14-30-05Z$/);
    assert.equal(await backupKind(backup), "pglite");
    const restored = await restorePglite(backup, join(root, "restored"));

    const back = new PGlite(restored);
    // The schema came along with schema_migrations: nothing to apply, nothing edited, nothing unknown.
    assert.deepEqual(await migrate(back, MIGRATIONS), { applied: [], changed: [], unknown: [] });
    assert.deepEqual(await counts(back), before);
    assert.deepEqual((await back.query("select id, name from snippets order by id")).rows, [{ id: "s1", name: "Hi" }, { id: "s2", name: "Bye" }]);
    // The audit log is still append-only after a restore.
    await assert.rejects(back.query("update audit_events set action = 'x'"), /append-only/);
    await back.close();

    // Never over a database in use: the target must be new or empty.
    await assert.rejects(restorePglite(backup, restored), /isn't empty/);
    // And only a database folder is taken for one.
    await mkdir(join(root, "junk"));
    await writeFile(join(root, "junk", "notes.txt"), "x");
    await assert.rejects(backupPglite(join(root, "junk"), join(root, "backups")), /PG_VERSION/);
    await assert.rejects(backupKind(join(root, "junk")), /PG_VERSION/);
    await assert.rejects(backupKind(join(root, "nothing-here")), /No backup/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the Postgres side: credentials go in libpq's environment, never on the command line", () => {
  const env = pgEnv("postgres://angel:p%40ss@db.example.com:5433/angel?sslmode=require&connect_timeout=5");
  assert.deepEqual(env, { PGHOST: "db.example.com", PGDATABASE: "angel", PGPORT: "5433", PGUSER: "angel", PGPASSWORD: "p@ss", PGSSLMODE: "require" });
  const dump = pgDumpArgs("/b/x.dump");
  assert.equal(dump.cmd, "pg_dump");
  assert.ok(dump.args.includes("--format=custom"));
  const restore = pgRestoreArgs("/b/x.dump", "angel_restored");
  assert.ok(restore.args.includes("--dbname=angel_restored") && restore.args.includes("--exit-on-error"));
  for (const a of [...dump.args, ...restore.args]) assert.ok(!a.includes("p@ss") && !a.includes("postgres://"), a);
  assert.throws(() => pgEnv("mysql://x/y"), /postgres/);
  assert.deepEqual(sourceOf({ DATABASE_URL: " postgres://h/d " }), { kind: "postgres", url: "postgres://h/d" });
  assert.deepEqual(sourceOf({ SM_DB_DIR: "/data/db" }), { kind: "pglite", dir: "/data/db" });
  assert.equal(stamp("postgres", new Date("2026-01-02T03:04:05Z")), "postgres-2026-01-02T03-04-05Z");
});
