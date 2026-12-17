import "server-only";
import { homedir } from "node:os";
import { isDemo } from "./auth.ts";
import { dbDriver } from "./config.ts";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { log } from "./log.ts";
import { allSignature, migrate, poolTransactions, type MigrateResult, type MigrationDb, type MigrationSet } from "./migrations.ts";
import { config } from "./config.ts";
import { namedScope } from "./scope.ts";
import { runScoped, scopeStatement, type DbScope } from "./tenancy.ts";

// One query helper over two engines: Postgres when DATABASE_URL is set (production; Neon's driver
// for Neon and on Vercel, node-postgres for any other server such as Docker's, lib/config.ts
// dbDriver), otherwise an embedded Postgres (PGlite) kept outside the synced LocalProjects tree. The schema is
// lib/migrations.ts: pending migrations are applied before the first query runs.
//
// Accounts (lib/tenancy.ts, F.4): in single mode (the default) every statement runs as it always has.
// In multi mode each one runs in its own transaction after the setting of its account (lib/scope.ts
// names it, or the request's session does: lib/tenants.ts), with database.appRole switched to so
// row-level security applies: on Neon both go as one HTTP transaction, one round trip; PGlite runs the
// two in a local transaction.

type Runner = (text: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
type ScopedRunner = (scope: DbScope, text: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
// What both Postgres drivers' Pool offer and this file uses.
type Pool = {
  query(text: string, params: unknown[]): Promise<{ rows: unknown[] }>;
  connect(): Promise<{ query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>; release(): void }>;
  end(): Promise<void>;
};
type Db = { run: Runner; scoped: ScopedRunner; migrations: MigrationDb };

let runner: Promise<Db> | null = null;
// The edition's own migrations (lib/edition.ts; the cloud package's tables), run after the core's by
// the same migrate(). None on a self-hosted copy. Imported when first needed: the edition's code uses
// this file.
const editionSets = async (): Promise<MigrationSet[]> => (await import("./editionserver.ts")).editionMigrations();
// Which migrations this code has, so a reloaded dev server notices a new one (worked out once per
// module load, as before).
let signed: Promise<string> | null = null;
const signature = () => (signed ??= editionSets().then((sets) => allSignature(sets)));

// Says what migrate() did when it is worth knowing; an edited or unknown migration is left as it is.
function report(r: MigrateResult) {
  if (r.applied.length) log.info("db migrations applied", { migrations: r.applied });
  if (r.changed.length) log.warn("db migrations edited after they ran here (not run again; put the change in a new migration)", { migrations: r.changed });
  if (r.unknown.length) log.warn("db has migrations this code doesn't know (a newer version ran here)", { migrations: r.unknown });
}

async function makeRunner(): Promise<Db> {
  // A demo preview on Vercel (lib/auth.ts isDemo) never touches the real database: it keeps a
  // throwaway one in /tmp.
  const demoOnVercel = !!process.env.VERCEL && isDemo();
  const url = demoOnVercel ? "" : process.env.DATABASE_URL;
  if (url) {
    const pool: Pool =
      dbDriver(process.env) === "pg"
        ? (new (await import("pg")).default.Pool({ connectionString: url }) as unknown as Pool)
        : (new (await import("@neondatabase/serverless")).Pool({ connectionString: url }) as unknown as Pool);
    const run: Runner = async (text, params) => {
      const r = await pool.query(text, params);
      return { rows: r.rows };
    };
    const migrations = poolTransactions(pool);
    try {
      report(await migrate(migrations, undefined, await editionSets()));
    } catch (e) {
      await pool.end().catch(() => {});
      throw e;
    }
    // Multi mode only. Neon: the scope and the statement as one HTTP transaction (one round trip).
    // node-postgres (Docker, a server next to the database): a transaction on one pooled client.
    let http: ReturnType<typeof import("@neondatabase/serverless").neon> | null = null;
    const scoped: ScopedRunner =
      dbDriver(process.env) === "pg"
        ? (scope, text, params) => runScoped(migrations, scope, config().database.appRole, text, params)
        : async (scope, text, params) => {
            http ??= (await import("@neondatabase/serverless")).neon(url);
            const s = scopeStatement(scope, config().database.appRole);
            const [, rows] = await http.transaction([http.query(s.text, s.params), http.query(text, params as unknown[])]);
            return { rows: rows as unknown[] };
          };
    return { run, scoped, migrations };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = demoOnVercel ? "/tmp/sterling-mail-demo-db" : process.env.SM_DB_DIR || join(homedir(), "SterlingMail", "db");
  mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir);
  try {
    report(await migrate(pg, undefined, await editionSets()));
  } catch (e) {
    // Let go of the directory so the next try can open it again.
    await pg.close().catch(() => {});
    throw e;
  }
  const run: Runner = async (text, params) => {
    const r = await pg.query(text, params as unknown[]);
    return { rows: r.rows };
  };
  const scoped: ScopedRunner = (scope, text, params) => runScoped(pg, scope, config().database.appRole, text, params);
  return { run, scoped, migrations: pg };
}

export async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  // Kept on globalThis so dev-server reloads reuse one PGlite instance (it holds a file lock).
  const g = globalThis as unknown as { __smDb?: Promise<Db>; __smMigrations?: string };
  if (!runner) runner = g.__smDb ??= makeRunner().then(async (d) => ((g.__smMigrations = await signature()), d));
  let db: Db;
  try {
    db = await runner;
  } catch (e) {
    // A failed connect (the database asleep, over quota, unreachable) must not be kept: a warm
    // function would replay the same error to every request until it is recycled. Try again next time.
    if (g.__smDb === runner) g.__smDb = undefined;
    runner = null;
    throw e;
  }
  // A reloaded dev server can carry a connection made before a migration was added; apply what is pending.
  const now = await signature();
  if (g.__smMigrations !== now) {
    // A dev server started before migrations existed holds a connection of the old shape.
    if (!db.migrations) throw new Error("[db] the database code changed under a running dev server; restart it");
    report(await migrate(db.migrations, undefined, await editionSets()));
    g.__smMigrations = now;
  }
  // Postgres text can't hold a NUL character; one in a request would only make the statement fail.
  if (params.some((p) => typeof p === "string" && p.includes("\u0000"))) params = params.map((p) => (typeof p === "string" ? p.replaceAll("\u0000", "") : p));
  if (config().tenancy !== "multi") return (await db.run(text, params)).rows as T[];
  if (!db.scoped) throw new Error("[db] the database code changed under a running dev server; restart it");
  const scope = namedScope() ?? (await (await import("./tenants.ts")).requestScope());
  return (await db.scoped(scope, text, params)).rows as T[];
}
