#!/usr/bin/env node
// Backups (roadmap M4.5, docs/REFERENCE.md "Backups", docs/OPS.md). Node 22 built-ins only.
//
//   node scripts/backup.mjs                       # the database this copy uses, into ./backups/
//   node scripts/backup.mjs --out ~/mail-backups  # somewhere else
//
// Which database: DATABASE_URL when set (any Postgres: `pg_dump --format=custom`, which needs the
// Postgres client tools, version 17 or newer, on the PATH), else the embedded one in SM_DB_DIR
// (default ~/SterlingMail/db), copied as a folder. Stop the server first for the embedded one: PGlite
// keeps its files open, and a copy taken while it writes may not open.
//
// What is in it: every table, so tokens and keys are in it encrypted (lib/crypt.ts) and stored mail
// content sealed. Keep the backup as safe as the database, and keep ENCRYPTION_KEY / SESSION_SECRET
// with it somewhere else: a backup without the key that sealed it can't open those columns.
// Uploads aren't backed up: they wait only until the email is sent (at most 7 days).
//
// Hosted on Neon: Neon keeps history itself (point-in-time restore, branches; docs/REFERENCE.md "Backups").
// This script is for an extra copy of your own, or for any other Postgres.

import { spawn } from "node:child_process";
import { cp, mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

// The name a backup gets: the kind and the time, sortable ("pglite-2026-11-01T14-30-05Z").
export const stamp = (kind, now = new Date()) => `${kind}-${now.toISOString().replace(/\.\d+Z$/, "Z").replace(/:/g, "-")}`;

export function defaultDbDir(env = process.env) {
  return env.SM_DB_DIR || join(homedir(), "SterlingMail", "db");
}

// Which database to back up, from env alone.
export function sourceOf(env = process.env) {
  const url = (env.DATABASE_URL || "").trim();
  return url ? { kind: "postgres", url } : { kind: "pglite", dir: defaultDbDir(env) };
}

// A postgres:// URL as libpq's environment variables, so the password never goes on a command line
// where `ps` would show it. Query options libpq knows (sslmode, …) come along.
export function pgEnv(url) {
  const u = new URL(url);
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("DATABASE_URL must be a postgres:// URL");
  const env = { PGHOST: decodeURIComponent(u.hostname), PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres" };
  if (u.port) env.PGPORT = u.port;
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const map = { sslmode: "PGSSLMODE", sslrootcert: "PGSSLROOTCERT", channel_binding: "PGCHANNELBINDING", options: "PGOPTIONS", application_name: "PGAPPNAME" };
  for (const [k, v] of u.searchParams) if (map[k]) env[map[k]] = v;
  return env;
}

// The arguments for pg_dump: the custom format (compressed, restorable table by table), without
// owners and grants so it restores into any database.
export function pgDumpArgs(file) {
  return { cmd: "pg_dump", args: ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`] };
}

// The embedded database: the folder, copied as it is. Refuses a folder that isn't a PGlite one.
export async function backupPglite(dir, outDir, now = new Date()) {
  const src = resolve(dir);
  const files = await readdir(src).catch(() => null);
  if (!files) throw new Error(`No database at ${src} (set SM_DB_DIR)`);
  if (!files.includes("PG_VERSION")) throw new Error(`${src} isn't an embedded database folder (no PG_VERSION)`);
  const dest = join(resolve(outDir), stamp("pglite", now));
  await mkdir(resolve(outDir), { recursive: true });
  await cp(src, dest, { recursive: true, errorOnExist: true, force: false });
  return dest;
}

export function run(cmd, args, extraEnv = {}) {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ...extraEnv } });
    p.on("error", (e) => fail(e.code === "ENOENT" ? new Error(`${cmd} isn't installed (Postgres client tools)`) : e));
    p.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`${cmd} exited with ${code}`))));
  });
}

export async function backupPostgres(url, outDir, now = new Date()) {
  await mkdir(resolve(outDir), { recursive: true });
  const file = join(resolve(outDir), `${stamp("postgres", now)}.dump`);
  const d = pgDumpArgs(file);
  await run(d.cmd, d.args, pgEnv(url));
  return file;
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string", default: "backups" }, help: { type: "boolean", short: "h" } } });
  if (values.help) {
    process.stdout.write("node scripts/backup.mjs [--out <folder>]\nBacks up DATABASE_URL with pg_dump, or the embedded database in SM_DB_DIR as a folder copy.\n");
    return;
  }
  const src = sourceOf();
  const out = src.kind === "postgres" ? await backupPostgres(src.url, values.out) : await backupPglite(src.dir, values.out);
  const size = (await stat(out)).isDirectory() ? "folder" : `${Math.round((await stat(out)).size / 1024)} KB`;
  process.stdout.write(`Backed up the ${src.kind === "postgres" ? "Postgres" : "embedded"} database to ${out} (${size}).\nKeep it with the same care as the database; the key that sealed its secrets (ENCRYPTION_KEY or SESSION_SECRET) is not in it.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((e) => {
    process.stderr.write(`backup: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
