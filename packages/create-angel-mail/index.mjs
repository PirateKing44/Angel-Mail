#!/usr/bin/env node
// create-angel-mail: start your own Angel Mail (roadmap M3.4, docs/OPEN-SOURCE-PLAN.md 4.1).
//
//   npx create-angel-mail my-mail            # run it with npm (it opens /setup until Gmail is set up)
//   npx create-angel-mail my-mail --docker   # run it with Docker Compose (app, Postgres, runner)
//
// It clones the app (or copies a folder you name with --from), writes .env.local (Docker: .env) with
// freshly generated secrets, and prints the next steps, which end at /setup. Node 22 built-ins only.
// Nothing is sent anywhere: the secrets are made here and written only to that file (mode 600).
// From a checkout, run `node packages/create-angel-mail/index.mjs`.

import { parseArgs } from "node:util";
import { cpSync, existsSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

// The product's name (lib/brand.ts DEFAULT_APP_NAME; test/brand.test.ts keeps them the same).
export const APP_NAME = "Angel Mail";
// Where the app comes from unless --from says otherwise (or CREATE_ANGEL_MAIL_FROM): the public repo.
export const DEFAULT_REPO = "https://github.com/PirateKing44/Angel-Mail.git";
export const DEFAULT_PORT = 3400;

export class CreateError extends Error {}

const USAGE = `create-angel-mail: start your own ${APP_NAME}

  npx create-angel-mail <folder> [options]

  --docker            set it up for Docker Compose (writes .env with a Postgres password)
  --email <address>   the Google account that may sign in (ALLOWED_EMAILS)
  --url <address>     where it will be opened (APP_URL); default http://localhost:${DEFAULT_PORT}
  --port <n>          the port on this machine (Docker; npm run dev uses ${DEFAULT_PORT})
  --from <git url|folder>  where to get the app (default ${DEFAULT_REPO})
  --branch <name>     the branch to clone
  --yes               don't ask anything
  --help`;

export function parseOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      docker: { type: "boolean", default: false },
      email: { type: "string" },
      url: { type: "string" },
      port: { type: "string" },
      from: { type: "string" },
      branch: { type: "string" },
      yes: { type: "boolean", short: "y", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return { help: true };
  if (positionals.length > 1) throw new CreateError(`One folder, please (got ${positionals.join(", ")}).`);
  const dir = positionals[0] || "angel-mail";
  if (!/^[A-Za-z0-9._/-]+$/.test(dir) || dir.split(/[\\/]/).includes("..")) throw new CreateError(`Use a plain folder name (letters, digits, . _ - /), not ${JSON.stringify(dir)}.`);
  let port = DEFAULT_PORT;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CreateError(`--port should be a port number, not ${values.port}.`);
  }
  const url = cleanUrl(values.url ?? `http://localhost:${port}`);
  const email = values.email === undefined ? undefined : cleanEmails(values.email);
  return {
    help: false,
    dir,
    docker: values.docker,
    port,
    url,
    email,
    from: values.from || process.env.CREATE_ANGEL_MAIL_FROM || process.env.CREATE_STERLING_MAIL_FROM || DEFAULT_REPO,
    branch: values.branch,
    yes: values.yes,
  };
}

export function cleanUrl(v) {
  let u;
  try {
    u = new URL(String(v).trim());
  } catch {
    throw new CreateError(`--url should be an address like https://mail.example.com, not ${v}.`);
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) throw new CreateError(`--url should be an http(s) address, not ${v}.`);
  return u.origin;
}

export function cleanEmails(v) {
  const list = String(v)
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  for (const e of list) if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e)) throw new CreateError(`Not an email address: ${e}`);
  return [...new Set(list)].join(",");
}

// 32 random bytes: SESSION_SECRET, ENCRYPTION_KEY, CRON_SECRET. Hex for the Postgres password, which
// sits inside DATABASE_URL in docker-compose.yml.
export const secret = () => randomBytes(32).toString("base64");
export const hexSecret = () => randomBytes(24).toString("hex");

// The env file's text. `gen` makes each secret (passed in so tests can pin them).
export function envText({ docker, url, port, email, date = new Date().toISOString().slice(0, 10) }, gen = { secret, hexSecret }) {
  const lines = [
    `# ${APP_NAME}: written by create-angel-mail on ${date}. It holds secrets: keep it out of git`,
    `# (it is in .gitignore${docker ? " and .dockerignore" : ""}) and never paste it anywhere public. .env.example explains every line.`,
    "",
    "# Where it is opened. Google sends you back here after sign-in.",
    `APP_URL=${url}`,
    "",
    "# Whose server this is: your Google account.",
    email ? `ALLOWED_EMAILS=${email}` : "ALLOWED_EMAILS=",
    "",
    docker
      ? "# From your own Google OAuth client. Open /setup for the steps."
      : "# From your own Google OAuth client. Open /setup for the steps.",
    "GOOGLE_CLIENT_ID=",
    "GOOGLE_CLIENT_SECRET=",
    "",
    "# Generated here, never sent anywhere. Changing SESSION_SECRET later signs everyone out.",
    `SESSION_SECRET=${gen.secret()}`,
    // A key id, then the key (lib/crypt.ts reads `id:base64`; more keys are added in front to rotate).
    `ENCRYPTION_KEY=k1:${gen.secret()}`,
    `CRON_SECRET=${gen.secret()}`,
  ];
  if (docker) {
    lines.push(
      "",
      "# Docker Compose (docker-compose.yml): the database's password, and the port on this machine.",
      `POSTGRES_PASSWORD=${gen.hexSecret()}`,
      `PORT=${port}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function envFileName(docker) {
  return docker ? ".env" : ".env.local";
}

// What the copy leaves behind: dependencies, builds, local data, git, anything with secrets in it.
const SKIP = new Set(["node_modules", ".next", "_local", ".git", ".vercel", ".claude", "ops", "research", ".neon", "installer", "xcuserdata"]);
export function keepPath(rel) {
  const parts = rel.split(sep).filter(Boolean);
  if (parts.some((p) => SKIP.has(p))) return false;
  const last = parts.at(-1) || "";
  if (last === ".env" || (last.startsWith(".env.") && last !== ".env.example")) return false;
  return true;
}

// The folder must be new or empty.
export function targetProblem(dir) {
  if (!existsSync(dir)) return null;
  if (!statSync(dir).isDirectory()) return `${dir} exists and isn't a folder.`;
  if (readdirSync(dir).length) return `${dir} already has files in it: pick a new folder name.`;
  return null;
}

const isGitUrl = (from) => /^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/.test(from) || from.endsWith(".git");

export function getTemplate(from, dir, branch, run = spawnSync) {
  if (!isGitUrl(from)) {
    const src = resolve(from);
    // angel.config.ts since N.1c; a copy from before has sterling.config.ts (lib/config.ts reads either).
    const configFile = ["angel.config.ts", "sterling.config.ts"].some((f) => existsSync(join(src, f)));
    if (!existsSync(join(src, "package.json")) || !configFile) throw new CreateError(`${from} isn't a copy of ${APP_NAME} (no package.json and angel.config.ts).`);
    const dest = resolve(dir);
    if (dest === src || dest.startsWith(src + sep)) {
      // Copying a checkout into a folder inside itself: skip the new folder too.
      const inside = relative(src, dest);
      cpSync(src, dest, { recursive: true, filter: (p) => keepPath(relative(src, p)) && !relative(src, p).startsWith(inside) });
    } else {
      cpSync(src, dest, { recursive: true, filter: (p) => keepPath(relative(src, p)) });
    }
    return "copied";
  }
  const args = ["clone", "--depth", "1", ...(branch ? ["--branch", branch] : []), from, dir];
  const r = run("git", args, { stdio: "inherit" });
  if (r.error) throw new CreateError(`git isn't available (${r.error.message}). Install git, or pass --from <folder> with a copy of the app.`);
  if (r.status !== 0) throw new CreateError(`git clone ${from} failed (exit ${r.status}).`);
  return "cloned";
}

// What to do next, with how long each step takes on a laptop with a decent connection (estimates
// until timed on a clean machine: roadmap M3 "Done when").
export function nextSteps({ dir, docker, url, email }) {
  const setup = `${url}/setup`;
  const steps = docker
    ? [
        ["docker compose up -d --build", "first build 3-5 min, then seconds"],
        [`open ${setup}`, "the Google client step by step, about 5 min"],
      ]
    : [
        ["npm install", "about 1 min"],
        ["npm run dev", "starts it; it prints the /setup link"],
        [`open ${setup}?code=…`, "npm run dev prints the link with its code; about 5 min"],
      ];
  const width = Math.max(...steps.map(([c]) => c.length)) + 2;
  const lines = [``, `${APP_NAME} is in ${dir}. Next:`, ``, `  cd ${dir}`, ...steps.map(([c, n]) => `  ${c.padEnd(width)}# ${n}`), ``];
  if (docker) {
    lines.push(
      `  The app shows as "unhealthy" until /setup is done (/api/health answers 503 until Gmail is set up).`,
      `  The secrets are already in .env; /setup says which lines to add.`,
    );
  } else {
    lines.push(`  The secrets are already in .env.local; /setup can write the plain settings there for you.`);
  }
  if (!email) lines.push(`  Add your Google address to ALLOWED_EMAILS in ${envFileName(docker)} (or in /setup).`);
  lines.push(`  For Vercel, see "Run it yourself" in docs/REFERENCE.md for the plan requirements and Deploy button.`, ``);
  return lines.join("\n");
}

export async function create(opts, { log = console.log, ask = null, run = spawnSync } = {}) {
  const problem = targetProblem(opts.dir);
  if (problem) throw new CreateError(problem);
  let email = opts.email;
  if (email === undefined && ask && !opts.yes) {
    const a = (await ask("Your Google address (who may sign in; Enter to skip): ")).trim();
    email = a ? cleanEmails(a) : undefined;
  }
  log(`Getting ${APP_NAME} from ${opts.from} …`);
  const how = getTemplate(opts.from, opts.dir, opts.branch, run);
  const file = join(opts.dir, envFileName(opts.docker));
  if (existsSync(file)) throw new CreateError(`${file} already exists; not touching it.`);
  writeFileSync(file, envText({ ...opts, email }), { mode: 0o600 });
  log(`${how === "cloned" ? "Cloned" : "Copied"} into ${opts.dir}; wrote ${file} with new secrets.`);
  log(nextSteps({ ...opts, email }));
  return { file, how };
}

async function main() {
  let opts;
  try {
    opts = parseOptions(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (opts.help) return void console.log(USAGE);
  const rl = process.stdin.isTTY && !opts.yes ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    await create(opts, { ask: rl ? (q) => rl.question(q) : null });
  } catch (e) {
    console.error(e instanceof CreateError ? e.message : e);
    process.exit(1);
  } finally {
    rl?.close();
  }
}

const self = (() => {
  try {
    return pathToFileURL(realpathSync(process.argv[1] || "")).href;
  } catch {
    return "";
  }
})();
if (self === import.meta.url) main();

