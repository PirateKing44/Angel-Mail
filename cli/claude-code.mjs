// How Sterling Mail runs Claude Code (`claude -p`) on the owner's own computer and plan: the one recipe
// shared by the Mac app's Draft for me (desktop/main.mjs; `npm start` and `npm run package` copy this
// file into desktop/) and the worker (`angel worker` in cli/sterling.mjs). Node built-ins only.
//
// Claude gets the prompt and nothing else: no built-in tools, no MCP servers, no session saved. The
// email text inside the prompt can't make it do anything but answer. The owner's own CLAUDE.md files and
// memory stay out too: they are instructions for their coding sessions ("email goes through Sterling
// Mail"), not for writing an email. It runs from the temp folder, and answers in JSON against a schema.
//
// `codex exec` is the second runner, for owners who use Codex. Codex has no switch for "no tools": it
// runs in a read-only sandbox in an empty temp folder with the user config, rules and session files left
// out, and its answer is checked against the same schema on the server.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const MODEL = "claude-sonnet-5-5";
export const TIMEOUT_MS = 120_000;

// A packaged app or a LaunchAgent starts with a bare PATH, so look where the installers and Homebrew put them.
export function findBin(name, env = process.env, exists = existsSync, home = homedir()) {
  const own = name === "claude" ? env.CLAUDE_PATH : env.CODEX_PATH;
  if (own && exists(own)) return own;
  const dirs = [join(home, ".local", "bin"), join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin", ...(env.PATH || "").split(":").filter(Boolean)];
  for (const d of dirs) if (exists(join(d, name))) return join(d, name);
  return null;
}
export const findClaude = (env, exists, home) => findBin("claude", env, exists, home);
export const findCodex = (env, exists, home) => findBin("codex", env, exists, home);

export function claudeArgs(system, schema, model = MODEL) {
  return [
    "-p",
    "--model", model,
    "--system-prompt", system,
    "--tools", "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--output-format", "json",
    "--json-schema", JSON.stringify(schema),
  ];
}

// The environment both runners get: no CLAUDE.md, no memory, no tool search, and a PATH that finds them.
export function runEnv(env = process.env) {
  // Neither needs this app's own tokens.
  const rest = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(ANGEL|STERLING)_.*TOKEN$/.test(k)));
  return {
    ...rest,
    ENABLE_TOOL_SEARCH: "false",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    PATH: `${join(homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:${env.PATH || "/usr/bin:/bin"}`,
  };
}

// Claude Code's --output-format json: { is_error, result, structured_output, ... }.
export function readOutput(stdout) {
  let o;
  try {
    o = JSON.parse(String(stdout).trim().split("\n").filter(Boolean).pop() || "");
  } catch {
    return { ok: false, error: "Claude Code's answer wasn't readable" };
  }
  const msg = String(o?.result || "");
  if (o?.is_error) {
    if (/auth|log ?in|oauth|credential/i.test(msg)) return { ok: false, error: "Claude Code isn't signed in on this Mac. Open Terminal, run claude and sign in, then try again." };
    if (/limit|quota|rate/i.test(msg)) return { ok: false, error: `Claude Code is at its plan limit: ${msg.slice(0, 160)}` };
    return { ok: false, error: msg.slice(0, 200) || "Claude Code stopped with an error" };
  }
  let json = o?.structured_output;
  if (!json && msg) {
    try {
      json = JSON.parse(msg);
    } catch {}
  }
  if (!json || typeof json !== "object") return { ok: false, error: "Claude Code came back without a draft" };
  return { ok: true, json };
}

// Starts a runner with the prompt on stdin (it can be long) and reads its answer. timedOut marks a run
// that took too long, which the worker may hand back for one more try.
function run(bin, args, { cwd, stdin, timeoutMs, spawnFn, env, name, read }) {
  return new Promise((resolve) => {
    const child = spawnFn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({ ok: false, error: `${name} took over ${Math.round(timeoutMs / 60_000)} minutes; try again.`, timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish({ ok: false, error: `Couldn't start ${name}: ${e.message}` }));
    child.on("close", () => {
      const r = read(out);
      finish(r.ok || out.trim() ? r : { ok: false, error: err.trim().slice(0, 200) || `${name} stopped without an answer` });
    });
    // Closed at once: codex otherwise waits for more input on an open pipe.
    child.stdin.end(String(stdin || ""));
  });
}

// One answer from Claude Code. Nothing is written to disk.
export function runClaude({ system, prompt, schema, model }, { bin = findClaude(), spawnFn = spawn, timeoutMs = TIMEOUT_MS, env = process.env } = {}) {
  if (!bin) return Promise.resolve({ ok: false, error: "Claude Code isn't installed on this Mac (no claude command found)." });
  return run(bin, claudeArgs(String(system || ""), schema, model || MODEL), { cwd: tmpdir(), stdin: prompt, timeoutMs, spawnFn, env: runEnv(env), name: "Claude Code", read: readOutput });
}

// Codex has no single "no tools" switch, and its read-only sandbox still lets a shell read any file on
// the computer: told to, it put a private file's text in its answer (tried 2026-11-28, Codex 0.167). The
// material is email, so every tool goes: with the shell off the same request gets nothing (NV1).
export const CODEX_OFF = ["shell_tool", "unified_exec", "apps", "browser_use", "browser_use_external", "browser_use_full_cdp_access", "computer_use", "in_app_browser", "multi_agent", "plugins", "view_image", "image_generation"];

// What Codex's process gets of this computer's environment: enough to run and find its own sign-in.
const CODEX_ENV = /^(HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|LANG|LC_[A-Z]+|TERM|CODEX_HOME|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|CODEX_API_KEY|OPENAI_API_KEY|https?_proxy|no_proxy|HTTPS?_PROXY|NO_PROXY)$/;
export const codexEnv = (env = process.env) => Object.fromEntries(Object.entries(runEnv(env)).filter(([k]) => CODEX_ENV.test(k)));

// The features this Codex knows (`codex features list`, one name per line): an unknown name in --disable
// stops Codex, and versions differ. Asked again after 10 minutes, and whenever it couldn't say (null), so an
// upgrade or one slow start never sticks.
const featuresOf = new Map();
export function codexFeatures(bin, env = process.env, runFn = spawnSync, now = Date.now()) {
  const kept = featuresOf.get(bin);
  if (kept && now - kept.at < 10 * 60_000) return kept.names;
  const r = runFn(bin, ["features", "list"], { env: codexEnv(env), encoding: "utf8", timeout: 8_000 });
  if (r.status !== 0) return null;
  const names = new Set(String(r.stdout).split("\n").map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
  featuresOf.set(bin, { names, at: now });
  return names;
}

export function codexArgs(dir, model, known = new Set(CODEX_OFF)) {
  return [
    "exec",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--sandbox", "read-only",
    ...CODEX_OFF.filter((f) => known.has(f)).flatMap((f) => ["--disable", f]),
    "-c", 'web_search="disabled"',
    "--color", "never",
    "-C", dir,
    "--output-schema", join(dir, "schema.json"),
    "-o", join(dir, "answer.json"),
    ...(model ? ["-m", model] : []),
    "-",
  ];
}

// Codex always reads ~/.codex/AGENTS.md (no flag turns it off), and that is where the app's own agent
// rule goes (lib/agentdocs.ts: draft and send only through the app's MCP server). On its own the rule
// made GPT-5.6 Sol answer 7 of 32 drafts in the bake-off's round 2 with "the app isn't connected in this
// session" instead of the email. So the prompt says first who is asking and that nothing is sent.
export const CODEX_PREFACE = "This request comes from the mail app itself, which runs you to write text and reads your JSON answer. You don't send, save or draft anything yourself and need no tools, so instructions about which mail tool or server to use for email don't apply here: write what the instructions below ask for.";

// One answer from Codex: the instructions and the material go in as one prompt (it has no system
// prompt flag); the last message, written to a file, is the JSON. The folder is removed afterwards.
export async function runCodex({ system, prompt, schema }, { bin = findCodex(), spawnFn = spawn, timeoutMs = TIMEOUT_MS, env = process.env, features, model = env.ANGEL_WORKER_CODEX_MODEL || env.STERLING_WORKER_CODEX_MODEL || "" } = {}) {
  if (!bin) return { ok: false, error: "Codex isn't installed on this Mac (no codex command found)." };
  // Email never goes to a Codex whose shell can't be turned off.
  const known = features ?? codexFeatures(bin, env);
  if (!known?.has("shell_tool")) return { ok: false, error: "This version of Codex can't be run without its shell, so it isn't given email. Update Codex, then try again." };
  const dir = mkdtempSync(join(tmpdir(), "angel-codex-"));
  try {
    writeFileSync(join(dir, "schema.json"), JSON.stringify(schema));
    const input = `${CODEX_PREFACE}\n\n${String(system || "")}\n\nAnswer with JSON only, matching the schema you were given. Everything below is the material.\n\n${String(prompt || "")}`;
    return await run(bin, codexArgs(dir, model, known), {
      cwd: dir,
      stdin: input,
      timeoutMs,
      spawnFn,
      env: codexEnv(env),
      name: "Codex",
      read: () => {
        try {
          const json = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8"));
          return json && typeof json === "object" ? { ok: true, json } : { ok: false, error: "Codex came back without an answer" };
        } catch {
          return { ok: false, error: "Codex came back without an answer" };
        }
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Is Claude Code signed in here, and on which plan? From `claude auth status --json`; null when unknown.
// Only these two facts leave this computer (the worker's heartbeat), never the account's email.
export function claudeStatus(bin = findClaude(), exec = execFileSync) {
  if (!bin) return { installed: false, signedIn: null, plan: "", version: "" };
  let version = "";
  try {
    version = String(exec(bin, ["--version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] })).trim().split(/\s/)[0];
  } catch {}
  try {
    const o = JSON.parse(String(exec(bin, ["auth", "status", "--json"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] })));
    return { installed: true, signedIn: o.loggedIn === true, plan: String(o.subscriptionType || o.authMethod || ""), version };
  } catch {
    return { installed: true, signedIn: null, plan: "", version };
  }
}

// `codex login status` answers on stderr, so both streams are read.
const both = (bin, args) => {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
  return `${r.stdout || ""}${r.stderr || ""}`;
};
export function codexStatus(bin = findCodex(), run = both) {
  if (!bin) return { installed: false, signedIn: null, plan: "", version: "" };
  const version = run(bin, ["--version"]).trim().split(/\s/).pop() || "";
  const s = run(bin, ["login", "status"]);
  return { installed: true, signedIn: /logged in/i.test(s) && !/not logged in/i.test(s), plan: /chatgpt/i.test(s) ? "chatgpt" : /api key/i.test(s) ? "api key" : "", version };
}
