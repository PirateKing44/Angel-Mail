#!/usr/bin/env node
// angel: Angel Mail from a shell, for agents that prefer commands to MCP (Hermes, Grok Bot,
// scripts, cron). It calls the same /mcp endpoint with the same tokens, so everything it writes lands
// in the owner's review queue (Agent drafts) and every permission check applies. Node 22, no packages.
// Roadmap N.1c step 1 (docs/RENAME-INTERNAL.md): the command is `angel`; `sterling` and `sterling-mail`
// still run this same file (and say the new name on stderr), and the older env vars, Keychain item and
// ~/.config/sterling-mail files are still read after the new ones. The file keeps its name, because
// LaunchAgents and ~/.local/bin links point at it. Token prefixes (smt_, smw_) stay.
// See cli/README.md.

import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, mkdirSync, chmodSync, statSync, realpathSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { SKILLS, WorkerAuthError, makeWorker } from "./worker.mjs";

export const EXIT = { ok: 0, input: 2, auth: 3, notFound: 4, server: 5 };
// The command's name, and the names it had before N.1c (same file, one stderr line about the new name).
export const COMMAND = "angel";
export const OLD_COMMANDS = ["sterling", "sterling-mail"];
// The folder the CLI keeps its files in; the one before N.1c is still read (never written).
export const CONFIG_DIR = join(homedir(), ".config", "angel-mail");
export const OLD_CONFIG_DIR = join(homedir(), ".config", "sterling-mail");
export const TOKEN_FILE = join(CONFIG_DIR, "token");
export const OLD_TOKEN_FILE = join(OLD_CONFIG_DIR, "token");
// The worker's own token (smw_, Settings → AI connections): Keychain account "worker", or this file.
export const WORKER_TOKEN_FILE = join(CONFIG_DIR, "worker-token");
export const OLD_WORKER_TOKEN_FILE = join(OLD_CONFIG_DIR, "worker-token");
// On a Mac the token lives in the login Keychain (service angel-mail, account sterling): one sign-in
// per Mac, readable by every shell and agent that runs as you, never in a file. The service before
// N.1c (sterling-mail) is read when the new one has nothing; logging in writes the new one and
// deletes the old.
export const KEYCHAIN = { service: "angel-mail", oldService: "sterling-mail", account: "sterling", worker: "worker" };
// Where the server is: ANGEL_MAIL_URL (or the older STERLING_MAIL_URL), else ~/.config/angel-mail/url
// (angel login asks once and saves it; ~/.config/sterling-mail/url is still read), else cli/url.txt
// beside this file (each clone's own, git-ignored, like desktop/url.txt). There is no default: every
// owner runs their own server.
export const URL_FILE = join(CONFIG_DIR, "url");
export const OLD_URL_FILE = join(OLD_CONFIG_DIR, "url");
export const LOCAL_URL_FILE = join(dirname(fileURLToPath(import.meta.url)), "url.txt");
// The product's name. The CLI ships on its own, so it keeps a copy of lib/brand.ts DEFAULT_APP_NAME
// (test/brand.test.ts checks they match). The owner's name comes from the server's answers (owner_name).
export const APP_NAME = "Angel Mail";
// The MCP request (base64 inside JSON) stops at about 4 MB; past this, say so before sending.
export const BIG_FILE = 3 * 1024 * 1024;

// An env var under its new name, else the name it had before N.1c ("" when neither is set).
export function envVar(env, name, old) {
  const v = env[name]?.trim() ? env[name] : env[old];
  return v?.trim() || "";
}

// What the command was run as: "sterling" or "sterling-mail" (an older link or bin) get one line on
// stderr naming the new command; stdout stays exactly as it was, since agents parse it.
export function renameNotice(argv1 = process.argv[1] || "") {
  const ran = basename(argv1);
  return OLD_COMMANDS.includes(ran) ? `${ran}: this command is now called ${COMMAND} (${ran} keeps working for now).` : "";
}

export class CliError extends Error {
  constructor(message, code = EXIT.input) {
    super(message);
    this.code = code;
  }
}

const USAGE = `angel: ${APP_NAME} from the shell (everything you write waits in Agent drafts)

  angel login                           store a token once (Keychain on a Mac; or set ANGEL_MAIL_TOKEN)
  angel accounts                        linked inboxes
  angel search "<gmail query>"          [--account a@b] [--folder inbox] [--limit 20]
  angel thread <thread-id>              [--account a@b]
  angel draft         --to a@b [--cc] [--bcc] --subject "…" (--body "…" | --body-file f.md|-) [--html]
                      [--attach path|url …] [--reply-to <thread-id> [--reply-all]] [--account a@b]
  angel request-send     same flags as draft, or --draft-id <id>; [--no-track]
  angel drafts                          your items in the queue [--status waiting|sent|returned|…]
  angel review <review-id>              what the owner did: their edits, their note
  angel revise <review-id>              same flags as draft (leave out --attach to keep the files)
  angel wait <review-id…>               until the owner acts on one [--timeout 50]
  angel feedback                        the owner's recent edits and notes [--account a@b]
  angel propose --file proposal.json    ask the owner to approve inbox actions (archive, unsubscribe…)
  angel reminders                       [--status waiting|returned|all] [--account a@b]
  angel remind <thread-id> <when>       e.g. "tomorrow 9am", "3 days" [--condition if_no_reply|regardless]
  angel workflows                       the named workflows (sort_inbox, draft_replies, follow_up…)
  angel workflow <name>                 print a workflow's steps to follow [--account a@b] [--arg key=value …]
  angel tools                           every tool the server offers this token
  angel call <tool> '<json args>'       any tool directly

  angel worker login                    store this computer's worker token (Settings → AI connections)
  angel worker                          write drafts for the phone with Claude Code on this computer, until
                                        stopped [--engine claude|codex] [--skills draft,profile,triage] [--once]
                                        (cli/install-worker.sh keeps it running on an always-on Mac)

  --json prints the server's answer as JSON. The server: ANGEL_MAIL_URL, else the one angel login saved.
  Exit codes: 0 ok, 2 bad input, 3 auth, 4 not found, 5 server.`;

const MIME = {
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".html": "text/html", ".json": "application/json", ".zip": "application/zip",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mov": "video/quicktime", ".mp4": "video/mp4", ".ics": "text/calendar",
};

// One --attach value: a URL passes through (the server downloads it, public https only); a local path
// is read and sent as base64. `warn` hears about files big enough to hit the request limit.
export function attachment(value, read = readFileSync, warn = () => {}) {
  if (/^https?:\/\//i.test(value)) {
    let name = "";
    try {
      name = decodeURIComponent(basename(new URL(value).pathname));
    } catch {}
    return { filename: name || "file", url: value };
  }
  let data;
  try {
    data = read(value);
  } catch {
    throw new CliError(`Can't read ${value}`, EXIT.input);
  }
  if (data.byteLength > BIG_FILE)
    warn(`${basename(value)} is ${(data.byteLength / 1048576).toFixed(1)} MB: requests over about 4 MB fail. Put it at a public https URL and attach that instead.`);
  return { filename: basename(value), content_type: MIME[extname(value).toLowerCase()] || "application/octet-stream", content_base64: Buffer.from(data).toString("base64") };
}

const DRAFT_OPTIONS = {
  to: { type: "string", multiple: true },
  cc: { type: "string", multiple: true },
  bcc: { type: "string", multiple: true },
  subject: { type: "string" },
  body: { type: "string" },
  "body-file": { type: "string" },
  html: { type: "boolean" },
  attach: { type: "string", multiple: true },
  "reply-to": { type: "string" },
  "reply-all": { type: "boolean" },
  account: { type: "string" },
  "draft-id": { type: "string" },
  "no-track": { type: "boolean" },
};
const COMMON = { json: { type: "boolean" }, help: { type: "boolean", short: "h" } };

// "a@b, c@d" and repeated flags both work.
const people = (v) => (v || []).flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);

function draftArgs(v, io) {
  const out = {};
  if (v.to) out.to = people(v.to);
  if (v.cc) out.cc = people(v.cc);
  if (v.bcc) out.bcc = people(v.bcc);
  if (v.subject !== undefined) out.subject = v.subject;
  if (v.body !== undefined && v["body-file"] !== undefined) throw new CliError("Give --body or --body-file, not both");
  if (v.body !== undefined) out.body = v.body;
  if (v["body-file"] !== undefined) {
    try {
      out.body = v["body-file"] === "-" ? io.stdin() : io.read(v["body-file"], "utf8").toString();
    } catch {
      throw new CliError(`Can't read ${v["body-file"]}`);
    }
  }
  if (v.html) out.body_is_html = true;
  if (v.attach) out.attachments = v.attach.map((a) => attachment(a, io.read, io.warn));
  if (v["reply-to"]) out.reply_to_thread_id = v["reply-to"];
  if (v["reply-all"]) out.reply_all = true;
  if (v.account) out.account = v.account;
  return out;
}

const DEFAULT_IO = { read: readFileSync, stdin: () => readFileSync(0, "utf8"), warn: (m) => process.stderr.write(`${COMMAND}: ${m}\n`) };

// argv (without node and the script) → what to do. Pure apart from reading files named in it.
export function parseCommand(argv, io = DEFAULT_IO) {
  const [cmd, ...rest] = argv;
  const parse = (options = {}, allowPositionals = false) => {
    try {
      return parseArgs({ args: rest, options: { ...COMMON, ...options }, allowPositionals, strict: true });
    } catch (e) {
      throw new CliError(e.message.replace(/^.*?: /, "").replace(/\. To specify a positional.*$/, ""));
    }
  };
  const one = (positionals, what) => {
    if (positionals.length !== 1) throw new CliError(`Give one ${what}`);
    return positionals[0];
  };
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return { kind: "help" };
  switch (cmd) {
    case "login":
      return { kind: "login" };
    case "tools": {
      const { values } = parse();
      return { kind: "tools", json: !!values.json };
    }
    case "accounts": {
      const { values } = parse();
      return { kind: "call", tool: "list_accounts", args: {}, json: !!values.json };
    }
    case "search": {
      const { values, positionals } = parse({ account: { type: "string" }, folder: { type: "string" }, limit: { type: "string" } }, true);
      const args = {};
      if (positionals.length) args.query = positionals.join(" ");
      if (values.account) args.account = values.account;
      if (values.folder) args.folder = values.folder;
      if (values.limit) args.limit = Number(values.limit);
      return { kind: "call", tool: "search_mail", args, json: !!values.json };
    }
    case "thread": {
      const { values, positionals } = parse({ account: { type: "string" } }, true);
      return { kind: "call", tool: "get_thread", args: { thread_id: one(positionals, "thread id"), ...(values.account ? { account: values.account } : {}) }, json: !!values.json };
    }
    case "draft":
    case "request-send": {
      const { values, positionals } = parse(DRAFT_OPTIONS, true);
      if (positionals.length) throw new CliError(`Unexpected: ${positionals.join(" ")}`);
      const args = draftArgs(values, io);
      if (cmd === "request-send") {
        if (values["draft-id"]) args.draft_id = values["draft-id"];
        if (values["no-track"]) args.track = false;
      } else if (values["draft-id"] || values["no-track"]) throw new CliError("--draft-id and --no-track are for request-send");
      if (!args.draft_id && !args.to?.length && !args.reply_to_thread_id) throw new CliError("Add --to (or --reply-to a thread)");
      return { kind: "call", tool: cmd === "draft" ? "create_draft" : "request_send", args, json: !!values.json };
    }
    case "revise": {
      const { values, positionals } = parse(DRAFT_OPTIONS, true);
      const id = one(positionals, "review id");
      if (values["draft-id"] || values["no-track"]) throw new CliError("--draft-id and --no-track are for request-send");
      return { kind: "call", tool: "revise_draft", args: { review_id: id, ...draftArgs(values, io) }, json: !!values.json };
    }
    case "drafts": {
      const { values } = parse({ status: { type: "string" }, limit: { type: "string" } });
      return { kind: "call", tool: "list_my_drafts", args: { ...(values.status ? { status: values.status } : {}), ...(values.limit ? { limit: Number(values.limit) } : {}) }, json: !!values.json };
    }
    case "review": {
      const { values, positionals } = parse({}, true);
      return { kind: "call", tool: "get_draft_review", args: { review_id: one(positionals, "review id") }, json: !!values.json };
    }
    case "wait": {
      const { values, positionals } = parse({ timeout: { type: "string" } }, true);
      if (!positionals.length) throw new CliError("Give one or more review ids");
      const timeout = values.timeout === undefined ? 50 : Number(values.timeout);
      if (!Number.isFinite(timeout) || timeout < 0 || timeout > 50) throw new CliError("--timeout is 0 to 50 seconds");
      return { kind: "call", tool: "wait_for_review", args: { review_ids: positionals, timeout_seconds: timeout }, json: !!values.json };
    }
    case "feedback": {
      const { values } = parse({ account: { type: "string" }, limit: { type: "string" } });
      return { kind: "call", tool: "get_writing_feedback", args: { ...(values.account ? { account: values.account } : {}), ...(values.limit ? { limit: Number(values.limit) } : {}) }, json: !!values.json };
    }
    case "propose": {
      const { values } = parse({ file: { type: "string" } });
      if (!values.file) throw new CliError("Give --file proposal.json");
      let args;
      try {
        args = JSON.parse(values.file === "-" ? io.stdin() : io.read(values.file, "utf8").toString());
      } catch {
        throw new CliError(`${values.file} isn't readable JSON`);
      }
      return { kind: "call", tool: "propose_actions", args, json: !!values.json };
    }
    case "reminders": {
      const { values } = parse({ status: { type: "string" }, account: { type: "string" } });
      return { kind: "call", tool: "list_reminders", args: { ...(values.status ? { status: values.status } : {}), ...(values.account ? { account: values.account } : {}) }, json: !!values.json };
    }
    case "remind": {
      const { values, positionals } = parse({ condition: { type: "string" }, account: { type: "string" } }, true);
      if (positionals.length < 2) throw new CliError(`Give a thread id and a time, e.g. ${COMMAND} remind <thread-id> "tomorrow 9am"`);
      const [thread_id, ...when] = positionals;
      return { kind: "call", tool: "set_reminder", args: { thread_id, when: when.join(" "), ...(values.condition ? { condition: values.condition } : {}), ...(values.account ? { account: values.account } : {}) }, json: !!values.json };
    }
    case "worker": {
      const { values, positionals } = parse({ engine: { type: "string" }, skills: { type: "string" }, once: { type: "boolean" } }, true);
      if (positionals.length > 1 || (positionals[0] && positionals[0] !== "login")) throw new CliError(`Use ${COMMAND} worker, or ${COMMAND} worker login`);
      const engine = values.engine || "claude";
      if (!["claude", "codex"].includes(engine)) throw new CliError("--engine is claude or codex");
      const skills = values.skills ? values.skills.split(",").map((x) => x.trim()).filter(Boolean) : SKILLS;
      const bad = skills.filter((x) => !SKILLS.includes(x));
      if (bad.length || !skills.length) throw new CliError(`--skills takes ${SKILLS.join(", ")}`);
      return positionals[0] === "login" ? { kind: "worker-login" } : { kind: "worker", engine, skills, once: !!values.once };
    }
    case "workflows": {
      const { values } = parse();
      return { kind: "workflows", json: !!values.json };
    }
    case "workflow": {
      const { values, positionals } = parse({ account: { type: "string" }, arg: { type: "string", multiple: true } }, true);
      const name = one(positionals, "workflow name (angel workflows lists them)");
      const args = {};
      for (const kv of values.arg || []) {
        const at = kv.indexOf("=");
        if (at < 1) throw new CliError(`--arg takes key=value, not ${kv}`);
        args[kv.slice(0, at).trim()] = kv.slice(at + 1).trim();
      }
      if (values.account) args.account = values.account;
      return { kind: "workflow", name, args, json: !!values.json };
    }
    case "call": {
      const { values, positionals } = parse({}, true);
      if (!positionals.length || positionals.length > 2) throw new CliError("Give a tool name and optional JSON arguments");
      let args = {};
      if (positionals[1]) {
        try {
          args = JSON.parse(positionals[1]);
        } catch {
          throw new CliError("The arguments aren't valid JSON");
        }
      }
      return { kind: "call", tool: positionals[0], args, json: !!values.json };
    }
    default:
      throw new CliError(`Unknown command: ${cmd}. Run ${COMMAND} help.`);
  }
}

// ---------- talking to the server ----------

function findKeychain(service, account) {
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

// The new service first, then the one from before N.1c.
export function readKeychain(account = KEYCHAIN.account) {
  if (process.platform !== "darwin") return "";
  return findKeychain(KEYCHAIN.service, account) || findKeychain(KEYCHAIN.oldService, account);
}

// Saved through `security -i` on stdin, so the token never appears in a process list.
function saveKeychain(token, account = KEYCHAIN.account) {
  if (process.platform !== "darwin" || !/^sm[tw]_[A-Za-z0-9_-]+$/.test(token)) return false;
  const label = account === KEYCHAIN.worker ? `${APP_NAME} worker token` : `${APP_NAME} token`;
  const r = spawnSync("security", ["-i"], {
    input: `add-generic-password -U -s ${KEYCHAIN.service} -a ${account} -l "${label}" -w ${token}\n`,
    stdio: ["pipe", "ignore", "ignore"],
  });
  if (r.status !== 0 || findKeychain(KEYCHAIN.service, account) !== token) return false;
  // One copy only: the item under the old service name goes once the new one is there.
  spawnSync("security", ["delete-generic-password", "-s", KEYCHAIN.oldService, "-a", account], { stdio: "ignore" });
  return true;
}

// The first file of `files` that holds something ("" when none does).
function firstFile(read, files) {
  for (const f of files) {
    try {
      const v = read(f, "utf8").toString().trim();
      if (v) return v;
    } catch {}
  }
  return "";
}

// ANGEL_MAIL_TOKEN (or STERLING_MAIL_TOKEN), then the Keychain, then the token file (new folder, then old).
export function readToken(env = process.env, read = readFileSync, keychain = readKeychain) {
  return envVar(env, "ANGEL_MAIL_TOKEN", "STERLING_MAIL_TOKEN") || keychain() || firstFile(read, [TOKEN_FILE, OLD_TOKEN_FILE]);
}

// The worker's token: ANGEL_WORKER_TOKEN (or STERLING_WORKER_TOKEN), then the Keychain (account
// "worker"), then its file (new folder, then old).
export function readWorkerToken(env = process.env, read = readFileSync, keychain = () => readKeychain(KEYCHAIN.worker)) {
  return envVar(env, "ANGEL_WORKER_TOKEN", "STERLING_WORKER_TOKEN") || keychain() || firstFile(read, [WORKER_TOKEN_FILE, OLD_WORKER_TOKEN_FILE]);
}

// A server address as written: the first line, https (or http on this computer), no trailing slash.
export function cleanUrl(v) {
  const s = String(v ?? "").split(/\r?\n/)[0].trim().replace(/\/+$/, "");
  return /^https:\/\/[^\s/]+/.test(s) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(s) ? s : "";
}

// The server: ANGEL_MAIL_URL (or STERLING_MAIL_URL), then the saved address (new folder, then old),
// then cli/url.txt; "" when none is set.
export function readUrl(env = process.env, read = readFileSync, files = [URL_FILE, OLD_URL_FILE, LOCAL_URL_FILE]) {
  const set = envVar(env, "ANGEL_MAIL_URL", "STERLING_MAIL_URL");
  if (set) return cleanUrl(set);
  for (const f of files) {
    try {
      const u = cleanUrl(read(f, "utf8").toString());
      if (u) return u;
    } catch {}
  }
  return "";
}

const NO_URL = `No server set. Run ${COMMAND} login (it asks for your ${APP_NAME} address), or set ANGEL_MAIL_URL.`;

// Which exit code a tool's error message means.
export function errorCode(message) {
  if (/token|not signed in|unauthori[sz]ed|forbidden|not one of your linked inboxes/i.test(message)) return EXIT.auth;
  if (/no such|not found|unknown tool|isn't here|none of these/i.test(message)) return EXIT.notFound;
  if (/gmail:|rate-limit|timed? ?out|server error|failed \(5\d\d\)/i.test(message)) return EXIT.server;
  return EXIT.input;
}

let rpcId = 0;
export async function rpc(method, params, { url, token, fetchFn = fetch } = {}) {
  let r;
  try {
    r = await fetchFn(`${url.replace(/\/$/, "")}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
  } catch (e) {
    throw new CliError(`Can't reach ${url}: ${e.cause?.code || e.message}`, EXIT.server);
  }
  if (r.status === 401) throw new CliError(`The token was refused. Make one in ${APP_NAME} → Agent access, then run ${COMMAND} login.`, EXIT.auth);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new CliError(`Server answered ${r.status}`, r.status >= 500 || !j ? EXIT.server : EXIT.input);
  if (j.error) throw new CliError(j.error.message, j.error.code === -32602 ? EXIT.notFound : EXIT.server);
  return j.result;
}

export async function callTool(tool, args, opts) {
  const res = await rpc("tools/call", { name: tool, arguments: args }, opts);
  if (res.isError) {
    const msg = String(res.content?.[0]?.text || "Tool failed").replace(/^Error:\s*/, "");
    throw new CliError(msg, errorCode(msg));
  }
  return res.structuredContent ?? JSON.parse(res.content?.[0]?.text || "{}");
}

// ---------- readable output ----------

const line = (...xs) => xs.filter((x) => x !== undefined && x !== "").join("  ");
// Servers before owner_* (F.2) sent allen_*; both are read.
const changed = (d) => d.owner_changed || d.allen_changed;
const queueLine = (d) =>
  line(d.review_id, `[${d.status}${d.version > 1 ? ` v${d.version}` : ""}]`, (d.to || []).join(", "), JSON.stringify(d.subject || ""), d.note ? `note: ${d.note}` : "", changed(d) ? `(${changed(d)})` : "");
// How the server names the owner (lib/owner.ts), "the owner" when it doesn't say.
const ownerOf = (out) => out.owner_name || "the owner";
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function format(tool, out) {
  switch (tool) {
    case "list_accounts":
      return out.accounts.map((a) => line(a.email, a.name, a.primary ? "(primary)" : "")).join("\n");
    case "search_mail":
      return out.threads.length ? out.threads.map((t) => line(t.thread_id, t.date?.slice(0, 10), t.unread ? "•" : " ", (t.participants || []).slice(0, 2).join(", "), JSON.stringify(t.subject))).join("\n") : "Nothing found.";
    case "get_thread":
      return [`${out.subject}  (${out.thread_id})`, ...out.messages.map((m) => `\n— ${m.from} · ${m.date}\n${m.text}`)].join("\n");
    case "create_draft":
    case "request_send":
    case "revise_draft":
      return `${tool === "request_send" ? `Waiting for ${ownerOf(out)} to send` : "Waiting in Agent drafts"}: ${out.review_url}\nreview id: ${out.review_id || out.request_id}`;
    case "list_my_drafts":
      return out.drafts.length ? out.drafts.map(queueLine).join("\n") : "No items in the queue.";
    case "get_draft_review": {
      const parts = [queueLine(out)];
      const note = out.owner_note || out.allen_note;
      if (note) parts.push(`${cap(ownerOf(out))}'s note: ${note}`);
      if (out.diff) parts.push(`${cap(ownerOf(out))} ${out.diff.summary.replace(/^you /, "")}:`, ...out.diff.paragraphs.map((p) => (p.op === "changed" ? `  - ${p.before}\n  + ${p.after}` : p.op === "added" ? `  + ${p.text}` : `  - ${p.text}`)));
      return parts.join("\n");
    }
    case "wait_for_review":
      return [out.decided ? `${cap(ownerOf(out))} acted:` : "Still waiting:", ...out.items.map(queueLine)].join("\n");
    case "list_reminders":
      return out.reminders.length ? out.reminders.map((r) => line(r.thread_id, r.remind_at, r.condition, JSON.stringify(r.subject))).join("\n") : "No reminders.";
    case "set_reminder":
      return `Remind ${out.remind_at} (${out.condition})`;
    default:
      return JSON.stringify(out, null, 2);
  }
}

// The named workflows (MCP prompts, lib/agentprompts.ts): one line each, then its arguments.
export function formatWorkflows(prompts) {
  if (!prompts?.length) return "This server has no workflows.";
  return prompts
    .map((p) => {
      const args = (p.arguments || []).map((a) => (a.required ? `--arg ${a.name}=…` : `[--arg ${a.name}=…]`)).join(" ");
      return `${p.name.padEnd(24)} ${p.title || ""}\n${"".padEnd(25)}${p.description}${args ? `\n${"".padEnd(25)}${COMMAND} workflow ${p.name} ${args}` : ""}`;
    })
    .join("\n");
}

// A workflow's text: what the agent follows.
export function workflowSteps(r) {
  return (r.messages || []).map((m) => m.content?.text || "").join("\n\n");
}

// ---------- main ----------

async function askSecret(prompt) {
  process.stderr.write(prompt);
  const tty = process.stdin.isTTY;
  if (tty) process.stdin.setRawMode(true);
  const token = await new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return resolve(buf.trim());
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") buf = buf.slice(0, -1);
        else buf += ch;
      }
    });
    process.stdin.on("end", () => resolve(buf.trim()));
  });
  if (tty) process.stdin.setRawMode(false);
  process.stdin.pause();
  process.stderr.write("\n");
  return token;
}

// Keeps a token: in the Keychain on a Mac, else in a file only you can read. `old` is the same file in
// the folder from before N.1c, removed so there is one copy.
function keep(token, account, file, old) {
  rmSync(old, { force: true });
  if (saveKeychain(token, account)) {
    rmSync(file, { force: true }); // one copy only
    return `Saved in the macOS Keychain (${KEYCHAIN.service}, ${account}).`;
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, token + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return `Saved to ${file} (only you can read it).`;
}

async function workerLogin(url) {
  const token = await askSecret(`Paste this computer's worker token (Settings → AI connections in ${url}), then Enter: `);
  if (!token.startsWith("smw_")) throw new CliError("That isn't a worker token (they start with smw_; make one under Settings → AI connections)");
  // Checked before it is kept, so a typo isn't saved.
  let hb;
  try {
    hb = await makeWorker({ url, token, status: () => ({}) }).heartbeat();
  } catch (e) {
    throw new CliError(e.message, e instanceof WorkerAuthError ? EXIT.auth : EXIT.server);
  }
  return `${keep(token, KEYCHAIN.worker, WORKER_TOKEN_FILE, OLD_WORKER_TOKEN_FILE)} This computer is the worker “${hb.label}”.`;
}

async function ask(prompt) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(prompt)).trim();
  } finally {
    rl.close();
  }
}

async function login(url) {
  let save = false;
  if (!url) {
    url = cleanUrl(await ask(`Your ${APP_NAME} address (https://…): `));
    if (!url) throw new CliError(`Give the address with https://, e.g. https://mail.example.com`);
    save = true;
  }
  const token = await askSecret(`Paste a token from ${APP_NAME} (Agent access in ${url}), then Enter: `);
  if (!token.startsWith("smt_")) throw new CliError(`That isn't a token from ${APP_NAME} (they start with smt_)`);
  // Checked before it is kept, so a typo isn't saved.
  await rpc("tools/list", {}, { url, token });
  let where = "";
  if (save) {
    mkdirSync(dirname(URL_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(URL_FILE, url + "\n", { mode: 0o600 });
    where = ` Server ${url} saved to ${URL_FILE}.`;
  }
  return `${keep(token, KEYCHAIN.account, TOKEN_FILE, OLD_TOKEN_FILE)}${where} Every new shell and agent on this computer uses it.`;
}

// Runs until stopped (SIGTERM from launchd, or Ctrl-C).
async function worker(url, env, c) {
  const token = readWorkerToken(env);
  if (!token) throw new CliError(`No worker token. Run ${COMMAND} worker login, or set ANGEL_WORKER_TOKEN.`, EXIT.auth);
  const stop = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => stop.abort());
  try {
    const r = await makeWorker({ url, token, engine: c.engine, skills: c.skills }).run({ once: c.once, signal: stop.signal });
    if (c.once) return r.ran ? (r.ok ? "Ran one job." : "Ran one job; it failed (see above).") : r.off ? "Switched off in Settings." : "No job came in.";
    return "Stopped.";
  } catch (e) {
    throw new CliError(e.message, e instanceof WorkerAuthError ? EXIT.auth : EXIT.server);
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const notice = renameNotice();
  if (notice) process.stderr.write(notice + "\n");
  const url = readUrl(env);
  try {
    const c = parseCommand(argv);
    if (c.kind === "help") return void process.stdout.write(USAGE + "\n");
    if (c.kind === "login") return void process.stdout.write((await login(url)) + "\n");
    if (!url) throw new CliError(NO_URL);
    if (c.kind === "worker-login") return void process.stdout.write((await workerLogin(url)) + "\n");
    if (c.kind === "worker") return void process.stdout.write((await worker(url, env, c)) + "\n");
    const token = readToken(env);
    if (!token) throw new CliError(`No token. Run ${COMMAND} login, or set ANGEL_MAIL_TOKEN.`, EXIT.auth);
    if (!envVar(env, "ANGEL_MAIL_TOKEN", "STERLING_MAIL_TOKEN"))
      for (const f of [TOKEN_FILE, OLD_TOKEN_FILE]) {
        try {
          if (statSync(f).mode & 0o077) process.stderr.write(`${COMMAND}: ${f} can be read by others; run chmod 600 on it.\n`);
        } catch {}
      }
    if (c.kind === "tools") {
      const r = await rpc("tools/list", {}, { url, token });
      return void process.stdout.write((c.json ? JSON.stringify(r.tools, null, 2) : r.tools.map((t) => `${t.name.padEnd(24)} ${t.description.split(". ")[0]}`).join("\n")) + "\n");
    }
    if (c.kind === "workflows") {
      const r = await rpc("prompts/list", {}, { url, token });
      return void process.stdout.write((c.json ? JSON.stringify(r.prompts, null, 2) : formatWorkflows(r.prompts)) + "\n");
    }
    if (c.kind === "workflow") {
      const r = await rpc("prompts/get", { name: c.name, arguments: c.args }, { url, token });
      return void process.stdout.write((c.json ? JSON.stringify(r, null, 2) : workflowSteps(r)) + "\n");
    }
    const out = await callTool(c.tool, c.args, { url, token });
    process.stdout.write((c.json ? JSON.stringify(out, null, 2) : format(c.tool, out)) + "\n");
  } catch (e) {
    process.stderr.write(`${COMMAND}: ${e.message}\n`);
    process.exitCode = e instanceof CliError ? e.code : EXIT.server;
  }
}

// Run when called as a command (also through a symlink), not when imported by the tests.
const self = (() => {
  try {
    return pathToFileURL(realpathSync(process.argv[1] || "")).href;
  } catch {
    return "";
  }
})();
if (self === import.meta.url) main();
