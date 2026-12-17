// Real Postgres for the opt-in suites (test/postgres.test.ts and an edition's own). Every other
// test runs on embedded PGlite; these run the same code paths on a real server through node-postgres,
// the way lib/db.ts does with DATABASE_DRIVER=pg (`migrate()` over `poolTransactions`, `runScoped`).
//
//   PG_TEST_URL=postgres://postgres@127.0.0.1:55417/postgres npm test
//
// PG_TEST_URL is a role on a throwaway local server that may create roles and databases (CI: the
// postgres:17 service in .github/workflows/ci.yml). Unset, the suites are skipped. Each run makes its
// own owner role (login and createrole, no superuser: like Neon's neondb_owner), its databases, and the
// app role docs/REFERENCE.md's setup makes, and drops them all at the end. Only a server on this machine is
// accepted, because the suites create and drop databases.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { poolTransactions, type MigrationDb } from "../lib/migrations.ts";

export const PG_TEST_URL = (process.env.PG_TEST_URL || "").trim();
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

// For node:test's `skip`: false when the suites should run.
export const pgSkip: string | false = PG_TEST_URL ? false : "set PG_TEST_URL to run on real Postgres (test/pgtest.ts)";

export type Rows = Record<string, unknown>[];
export type TestDb = {
  name: string;
  url: string;
  pool: pg.Pool;
  // What lib/db.ts hands migrate() and runScoped() on node-postgres.
  db: MigrationDb;
  run: (text: string, params?: unknown[]) => Promise<Rows>;
};
export type Cluster = {
  owner: string;
  // A name for one more app role (roles are server-wide, so each database that runs docs/REFERENCE.md's
  // setup gets its own); dropped at the end.
  newRole(): string;
  // A new, empty database owned by `owner`, connected as `owner`.
  database(): Promise<TestDb>;
  end(): Promise<void>;
};

export async function pgCluster(): Promise<Cluster> {
  const base = new URL(PG_TEST_URL);
  if (!/^postgres(ql)?:$/.test(base.protocol)) throw new Error("PG_TEST_URL must be a postgres:// URL");
  if (!LOCAL.has(base.hostname)) throw new Error(`PG_TEST_URL must point at a server on this machine (localhost), not ${base.hostname}`);
  const tag = randomBytes(4).toString("hex");
  const owner = `sm_verify_owner_${tag}`;
  const roles: string[] = [];
  const password = randomBytes(16).toString("hex");
  const admin = new pg.Pool({ connectionString: PG_TEST_URL, max: 2 });
  await admin.query(`create role ${owner} login createrole nosuperuser nobypassrls password '${password}'`);
  const made: TestDb[] = [];
  let n = 0;
  return {
    owner,
    newRole: () => {
      roles.push(`sm_verify_app_${tag}_${roles.length + 1}`);
      return roles.at(-1)!;
    },
    async database() {
      const name = `sm_verify_${tag}_${++n}`;
      await admin.query(`create database ${name} owner ${owner}`);
      const u = new URL(PG_TEST_URL);
      u.username = owner;
      u.password = password;
      u.pathname = `/${name}`;
      const pool = new pg.Pool({ connectionString: u.href, max: 6 });
      const t: TestDb = { name, url: u.href, pool, db: poolTransactions(pool as never), run: async (text, params = []) => (await pool.query(text, params)).rows };
      made.push(t);
      return t;
    },
    async end() {
      for (const t of made) await t.pool.end().catch(() => {});
      for (const t of made) await admin.query(`drop database if exists ${t.name} with (force)`);
      for (const r of roles) await admin.query(`drop role if exists ${r}`);
      await admin.query(`drop role if exists ${owner}`);
      await admin.end();
    },
  };
}

// The tables as the server holds them: columns with types, defaults and nulls, and every index.
export async function shape(run: TestDb["run"]) {
  const cols = await run(
    `select table_name, column_name, data_type, column_default, is_nullable from information_schema.columns
     where table_schema = 'public' order by table_name, column_name`,
  );
  const idx = await run(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by indexname`);
  return { cols, idx };
}

// Every public table's row count.
export async function counts(run: TestDb["run"]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const r of await run("select tablename as t from pg_tables where schemaname = 'public' order by 1")) {
    const t = String(r.t);
    out[t] = Number((await run(`select count(*)::int as n from ${t}`))[0].n);
  }
  return out;
}
