// One-click connect for the agents on this Mac (Settings → AI connections, in the Mac app only).
// Each agent is set up with its own command where it has one, so its config stays its own: Claude
// Code and Gemini CLI get the server with a token in its header (no sign-in step), Codex signs in
// (its config can't hold a header, so the owner presses Approve once on the page it opens), and Hermes
// gets a marked block in ~/.hermes/config.yaml. No Electron here, so tests can run it.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

// The server's key in each agent's config. New connections are angel-mail (roadmap N.1c step 1,
// docs/RENAME-INTERNAL.md); an agent already set up as sterling-mail keeps that name when it is set up
// again here, so its instructions and allowed-tool lists (mcp__sterling-mail__…) keep matching. Step 2
// will offer the rename.
export const NAME = "angel-mail";
export const OLD_NAME = "sterling-mail";
export const NAMES = [NAME, OLD_NAME];
// The marked block in ~/.hermes/config.yaml: written with the new markers, found under either.
const BEGIN = "# angel-mail:begin";
const END = "# angel-mail:end";
const MARKERS = [
  [BEGIN, END],
  ["# sterling-mail:begin", "# sterling-mail:end"],
];

const home = () => process.env.HOME || homedir();
// Apps opened from the Dock get a bare PATH; the CLIs (and node, for Gemini CLI) live in these.
const binDirs = () => [join(home(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", join(home(), ".npm-global/bin"), join(home(), ".bun/bin")];
const envPath = () => [...binDirs(), process.env.PATH || "/usr/bin:/bin"].join(":");

// id: the AGENT_APPS id in lib/agentdocs.ts. auth "token": the page makes a token and passes it in;
// "signin": the agent opens Angel Mail's approval page itself.
export const LOCAL_AGENTS = {
  claude: { bin: "claude", app: "Claude Code", auth: "token" },
  codex: { bin: "codex", app: "Codex", auth: "signin" },
  google: { bin: "gemini", app: "Gemini CLI", auth: "token" },
  hermes: { bin: "hermes", app: "Hermes", auth: "token" },
};

export function findCli(bin) {
  return binDirs().map((d) => join(d, bin)).find((p) => existsSync(p)) || null;
}

const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const json = (p) => {
  try {
    return JSON.parse(read(p) || "{}");
  } catch {
    return {};
  }
};

// The names each agent's config already lists the server under (read from its files, so it's
// instant): angel-mail and/or the older sterling-mail. installedName: the first, or null.
export function installedNames(id) {
  const h = home();
  const has = (name) => {
    if (id === "claude") return !!json(join(process.env.CLAUDE_CONFIG_DIR || h, ".claude.json")).mcpServers?.[name];
    if (id === "codex") return new RegExp(`^\\[mcp_servers\\.(?:"${name}"|${name})\\]`, "m").test(read(join(process.env.CODEX_HOME || join(h, ".codex"), "config.toml")));
    if (id === "google") return !!json(join(h, ".gemini/settings.json")).mcpServers?.[name];
    if (id === "hermes") return new RegExp(`^\\s+${name}:\\s*$`, "m").test(read(join(h, ".hermes/config.yaml")));
    return false;
  };
  return NAMES.filter(has);
}

export function installedName(id) {
  return installedNames(id)[0] || null;
}

export function isInstalled(id) {
  return !!installedName(id);
}

export function status() {
  const agents = {};
  for (const [id, a] of Object.entries(LOCAL_AGENTS)) agents[id] = { app: a.app, auth: a.auth, cli: !!findCli(a.bin), installed: isInstalled(id) };
  return { host: hostname().replace(/\.local$/, ""), agents };
}

function run(file, args, timeout = 60_000) {
  return new Promise((resolve, reject) =>
    execFile(file, args, { timeout, env: { ...process.env, PATH: envPath() } }, (err, stdout, stderr) => {
      if (err) reject(new Error((String(stderr || stdout).trim().split("\n").pop() || err.message).slice(0, 200)));
      else resolve(String(stdout));
    }),
  );
}
const quiet = (p) => p.catch(() => undefined);

// The Hermes block: replaces our marked block (old or new markers), or adds the server under an
// mcp_servers: that's already there, or appends one. Anything else in the file stays as it is. `name`:
// the server's key (the one an existing block used, else angel-mail).
export function hermesConfig(text, url, token, name = NAME) {
  const out = removeHermes(text);
  const entry = (pad) => [`${pad}${BEGIN}`, `${pad}${name}:`, `${pad}  url: ${url}`, `${pad}  headers:`, `${pad}    Authorization: "Bearer ${token}"`, `${pad}${END}`];
  const lines = out.split("\n");
  const at = lines.findIndex((l) => /^mcp_servers:\s*$/.test(l));
  if (at < 0 && lines.some((l) => /^mcp_servers:/.test(l))) throw new Error(`~/.hermes/config.yaml writes mcp_servers on one line; add Angel Mail (${name}) there by hand`);
  if (at >= 0) {
    lines.splice(at + 1, 0, ...entry("  "));
    return lines.join("\n");
  }
  const body = out.replace(/\n*$/, "");
  return `${body}${body ? "\n\n" : ""}${BEGIN}\nmcp_servers:\n${entry("  ").slice(1, -1).join("\n")}\n${END}\n`;
}

export function removeHermes(text) {
  let out = text;
  for (const [begin, end] of MARKERS) {
    const lines = out.split("\n");
    const a = lines.findIndex((l) => l.trim() === begin);
    const b = lines.findIndex((l, i) => i > a && l.trim() === end);
    if (a < 0 || b < 0) continue;
    lines.splice(a, b - a + 1);
    out = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  }
  return out;
}

const hasBlock = (text) => MARKERS.some(([begin]) => text.split("\n").some((l) => l.trim() === begin));

const TOKEN = /^smt_[A-Za-z0-9_-]{20,}$/;

// url: Angel Mail's /mcp (the app passes its own origin, never the page). token: for "token" agents.
// Set up under the name the agent already uses for it (an older sterling-mail stays sterling-mail),
// else angel-mail.
export async function install(id, { url, token }) {
  const a = LOCAL_AGENTS[id];
  if (!a) throw new Error("Unknown agent");
  if (a.auth === "token" && !TOKEN.test(token || "")) throw new Error("Missing token");
  const name = installedName(id) || NAME;
  if (id === "hermes") {
    const p = join(home(), ".hermes/config.yaml");
    if (!existsSync(p)) throw new Error("Hermes isn't set up on this Mac (no ~/.hermes/config.yaml)");
    // An entry Hermes added itself (hermes mcp add) is removed first, so there's only one.
    const cli = findCli(a.bin);
    if (!hasBlock(read(p)) && isInstalled(id) && cli) await quiet(run(cli, ["mcp", "remove", name]));
    writeFileSync(p, hermesConfig(read(p), url, token, name));
    return { done: true, note: "Type /reload-mcp in Hermes (or start a new chat)." };
  }
  const cli = findCli(a.bin);
  if (!cli) throw new Error(`${a.app} isn't installed on this Mac`);
  if (id === "claude") {
    await quiet(run(cli, ["mcp", "remove", "--scope", "user", name]));
    await run(cli, ["mcp", "add-json", "--scope", "user", name, JSON.stringify({ type: "http", url, headers: { Authorization: `Bearer ${token}` } })]);
    return { done: true, note: "New Claude Code chats have it." };
  }
  if (id === "google") {
    await quiet(run(cli, ["mcp", "remove", "--scope", "user", name]));
    // -H takes several values, so it goes after the name and URL.
    await run(cli, ["mcp", "add", "--scope", "user", "--transport", "http", name, url, "-H", `Authorization: Bearer ${token}`]);
    return { done: true, note: "New Gemini CLI sessions have it." };
  }
  // Codex: adding it starts the sign-in by itself (opens Angel Mail's approval page and waits for
  // the browser's answer), up to 5 minutes.
  await quiet(run(cli, ["mcp", "remove", name]));
  await run(cli, ["mcp", "add", name, "--url", url], 300_000);
  return { done: true, note: "New Codex chats have it." };
}

// Removes the server under whichever name it has (both, if both are there).
export async function remove(id) {
  const a = LOCAL_AGENTS[id];
  if (!a) throw new Error("Unknown agent");
  if (id === "hermes") {
    const p = join(home(), ".hermes/config.yaml");
    const text = read(p);
    if (hasBlock(text)) writeFileSync(p, removeHermes(text));
    else if (findCli(a.bin)) for (const n of NAMES) await quiet(run(findCli(a.bin), ["mcp", "remove", n]));
    return { done: true };
  }
  const cli = findCli(a.bin);
  if (!cli) throw new Error(`${a.app} isn't installed on this Mac`);
  const names = installedNames(id);
  for (const n of names.length ? names : [NAME]) await run(cli, id === "codex" ? ["mcp", "remove", n] : ["mcp", "remove", "--scope", "user", n]);
  return { done: true };
}
