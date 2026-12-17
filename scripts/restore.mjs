#!/usr/bin/env node
// Restore a backup from scripts/backup.mjs (docs/REFERENCE.md "Backups", docs/OPS.md). Node 22 built-ins only.
//
//   node scripts/restore.mjs backups/pglite-2026-11-01T14-30-05Z --to ~/SterlingMail/db-restored
//   node scripts/restore.mjs backups/postgres-2026-11-01T14-30-05Z.dump --to "postgres://…/angel_restored"
//
// It always restores into a database you name with --to, never over the one in use: an embedded one
// into a folder that doesn't exist yet (or is empty), a Postgres dump into an empty database you made
// for it (`createdb angel_restored`). Point SM_DB_DIR or DATABASE_URL at it once you have looked, and
// start the server: migrations see the schema as up to date (schema_migrations came along) and run
// only what is newer than the backup. The same ENCRYPTION_KEY / SESSION_SECRET must be set, or the
// sealed columns (Google tokens, model keys, stored drafts) can't be opened.

import { cp, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { pgEnv, run } from "./backup.mjs";

// What a backup is, from its path: a PGlite folder or a pg_dump file.
export async function backupKind(path) {
  const s = await stat(path).catch(() => null);
  if (!s) throw new Error(`No backup at ${path}`);
  if (s.isDirectory()) {
    if (!(await readdir(path)).includes("PG_VERSION")) throw new Error(`${path} isn't an embedded database backup (no PG_VERSION)`);
    return "pglite";
  }
  return "postgres";
}

// A copy of the backup folder at `to`, which must not exist yet or be empty.
export async function restorePglite(backup, to) {
  const dest = resolve(to);
  const there = await readdir(dest).catch(() => null);
  if (there && there.length) throw new Error(`${dest} isn't empty; restore into a new folder`);
  await cp(resolve(backup), dest, { recursive: true, errorOnExist: true, force: false });
  return dest;
}

// pg_restore into the database at `url` (made empty for it). --exit-on-error so a half restore is
// loud; no owners or grants, so it fits a database with other role names.
export function pgRestoreArgs(file, dbname) {
  return { cmd: "pg_restore", args: ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", `--dbname=${dbname}`, file] };
}

// --dbname takes only the name; host, user and password go in the environment (pgEnv).
export async function restorePostgres(file, url) {
  const env = pgEnv(url);
  const a = pgRestoreArgs(resolve(file), env.PGDATABASE);
  await run(a.cmd, a.args, env);
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { to: { type: "string" }, help: { type: "boolean", short: "h" } } });
  const backup = positionals[0];
  if (values.help || !backup || !values.to) {
    process.stdout.write("node scripts/restore.mjs <backup> --to <new folder | postgres:// URL of an empty database>\n");
    if (!values.help) process.exitCode = 1;
    return;
  }
  const kind = await backupKind(backup);
  if (kind === "pglite") {
    if (/^postgres(ql)?:/.test(values.to)) throw new Error("An embedded backup restores into a folder; use pg_dump on a running copy to move it into Postgres");
    const dest = await restorePglite(backup, values.to);
    process.stdout.write(`Restored into ${dest}. Start the server with SM_DB_DIR=${dest} to use it.\n`);
  } else {
    if (!/^postgres(ql)?:/.test(values.to)) throw new Error("A Postgres dump restores into a database: --to postgres://…");
    if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim() === values.to.trim()) throw new Error("--to is the database this copy uses now; restore into a new, empty one");
    await restorePostgres(backup, values.to);
    process.stdout.write("Restored. Point DATABASE_URL at it and start the server; migrations run only what is newer than the backup.\n");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((e) => {
    process.stderr.write(`restore: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
