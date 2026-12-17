import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENT_RULE, agentRule, agentSetups, serverInstructions } from "../lib/agentdocs.ts";

test("docs/agent-instructions.md carries the rule word for word", () => {
  const doc = readFileSync(new URL("../docs/agent-instructions.md", import.meta.url), "utf8");
  // Written with the angel-mail markers (N.1c); readers accept the older sterling-mail ones too.
  const m = doc.match(/<!-- (angel-mail|sterling-mail):rule -->\n([\s\S]*?)\n<!-- \/\1:rule -->/);
  assert.ok(m, "rule markers present");
  assert.equal(m![1], "angel-mail", "the doc carries the new markers");
  assert.equal(m![2], AGENT_RULE);
});

test("server instructions name the queue tools and forbid other mail tools", () => {
  const text = serverInstructions({ owner: "Alex", app: "Angel Mail" });
  for (const w of ["create_draft", "request_send", "revise_draft", "wait_for_review", "Never use another Gmail or email tool", "25 MB", "list_accounts"]) assert.ok(text.includes(w), w);
});

test("the cloud's instructions (the directory plugins' server) leave other tools alone (PL.1)", () => {
  const listed = serverInstructions({ owner: "Alex", app: "Angel Mail" }, { listed: true });
  for (const w of ["create_draft", "request_send", "revise_draft", "wait_for_review", "Agent drafts", "nothing is sent until they press Send"]) assert.ok(listed.includes(w), w);
  assert.doesNotMatch(listed, /\b(never use|always use)\b/i);
  assert.doesNotMatch(listed, /\bGmail or email tool\b/);
});

test("the rule and the instructions name the owner and the product, with no marker left (F.2, N.1a)", () => {
  // With Alex's Google profile and no config, his agents read his name, as before F.2.
  const alex = agentRule("Alex", "Angel Mail");
  // New connections are angel-mail; agents set up as sterling-mail are named too, so both keep working (N.1c).
  assert.ok(alex.startsWith("Email for Alex goes through Angel Mail (MCP server `angel-mail` (older setups: `sterling-mail`), or the `angel` command (older installs: `sterling`)"), alex);
  assert.ok(alex.includes("until Alex sends it; tell them it is there and give them the review_url."));
  const text = serverInstructions({ owner: "Alex", app: "Angel Mail" });
  assert.ok(text.startsWith("Angel Mail: Alex's email across their linked inboxes."), text);
  assert.ok(text.includes("give it to Alex.") && text.includes("ask Alex."));
  // Nobody named: "the owner"; the doc's copy is that one, under the default name.
  assert.ok(AGENT_RULE.startsWith("Email for the owner goes through Angel Mail"));
  for (const t of [alex, text, AGENT_RULE, serverInstructions({ owner: "the owner", app: "X Mail" })]) {
    assert.doesNotMatch(t, /\{(owner|Owner|app)\}/);
    assert.doesNotMatch(t, /\b(Sterling Mail|he|him|his)\b/);
  }
});

test("every agent block uses the server URL; sign-in blocks need no token, the others use it", () => {
  const s = agentSetups("https://mail.example.com", "smt_TEST");
  // A server of your own: no plugin blocks (the plugins connect to the hosted cloud, lib/plugins.ts).
  assert.deepEqual(s.map((x) => x.id), ["codex", "chatgpt", "claude", "claude-app", "hermes", "gemini", "grok", "grok-web", "cursor", "vscode", "uriel", "openclaw", "shell", "generic"]);
  for (const x of s) {
    if (x.id !== "shell") assert.ok(x.code.includes("https://mail.example.com/mcp"), x.id);
    if (x.signIn) assert.ok(!x.code.includes("smt_TEST"), `${x.id} signs in, no token`);
    else assert.ok(x.code.includes("smt_TEST"), x.id);
  }
  // New connections use the angel-mail key and remove an older sterling-mail entry first (N.1c).
  assert.ok(s.find((x) => x.id === "codex")!.code.includes("codex mcp login angel-mail"));
  for (const id of ["codex", "claude", "hermes", "gemini"]) {
    const code = s.find((x) => x.id === id)!.code;
    assert.match(code.split("\n")[0], /mcp remove .*sterling-mail$/, id);
    assert.match(code, /mcp add .*angel-mail /, id);
    assert.doesNotMatch(code, /mcp add .*sterling-mail/, id);
  }
  assert.match(s.find((x) => x.id === "shell")!.code, /^angel login/);
  // OpenClaw adds the server over MCP with the token in its header (its OAuth callback is its own gateway).
  const claw = s.find((x) => x.id === "openclaw")!.code.split("\n");
  assert.match(claw[0], /^openclaw mcp set angel-mail '/);
  assert.deepEqual(JSON.parse(claw[0].slice(claw[0].indexOf("'") + 1, -1)), { url: "https://mail.example.com/mcp", transport: "streamable-http", headers: { Authorization: "Bearer smt_TEST" } });
  assert.ok(s.find((x) => x.id === "hermes")!.code.includes("--auth oauth"));
  // Grok Bot adds the server as a custom connector: the URL alone, then sign-in.
  assert.equal(s.find((x) => x.id === "grok")!.code, "https://mail.example.com/mcp");
  assert.equal(s.find((x) => x.id === "grok-web")!.code, "https://mail.example.com/mcp");
  // Cursor and VS Code add the URL and sign in (Cursor's cursor:// callback is an app scheme, lib/oauth.ts).
  assert.deepEqual(JSON.parse(s.find((x) => x.id === "cursor")!.code), { mcpServers: { "angel-mail": { url: "https://mail.example.com/mcp" } } });
  assert.equal(s.find((x) => x.id === "vscode")!.code, `code --add-mcp '{"name":"angel-mail","type":"http","url":"https://mail.example.com/mcp"}'`);
  // Uriel imports an http server with the token in the header (its own MCP sign-in can't register).
  assert.deepEqual(JSON.parse(s.find((x) => x.id === "uriel")!.code), {
    mcpServers: { "angel-mail": { type: "http", url: "https://mail.example.com/mcp", headers: { Authorization: "Bearer smt_TEST" } } },
  });
});

test("AI connections: each connection belongs to the agent it names", async () => {
  const { AGENT_APPS, agentOf } = await import("../lib/agentdocs.ts");
  assert.deepEqual(AGENT_APPS.map((a) => a.id), ["codex", "claude", "grok", "cursor", "uriel", "hermes", "google", "openclaw"]);
  // Every block an agent lists exists on the hosted cloud, where the plugin blocks are offered too.
  const ids = agentSetups("https://app.angelmail.io", "t").map((s) => s.id);
  for (const a of AGENT_APPS) for (const s of a.setups) assert.ok(ids.includes(s), `${a.id} → ${s}`);
  assert.equal(agentOf({ label: "Claude Code on laptop" }), "claude");
  assert.equal(agentOf({ label: "Sterling Mail", clientName: "Codex" }), "codex");
  assert.equal(agentOf({ label: "ChatGPT" }), "codex");
  assert.equal(agentOf({ label: "Grok Bot" }), "grok");
  assert.equal(agentOf({ label: "Uriel" }), "uriel");
  // Grok Bot signs in as Cursor's client: its label decides. Cursor itself, VS Code and Windsurf are Cursor's row.
  assert.equal(agentOf({ label: "Grok Bot", clientName: "Cursor" }), "grok");
  assert.equal(agentOf({ label: "Cursor", clientName: "Cursor" }), "cursor");
  assert.equal(agentOf({ label: "Agent", clientName: "Visual Studio Code" }), null);
  assert.equal(agentOf({ label: "VS Code" }), "cursor");
  assert.equal(agentOf({ label: "Mac mini", clientName: "aionui" }), "uriel");
  assert.equal(agentOf({ label: "hermes on mini" }), "hermes");
  assert.equal(agentOf({ label: "Gemini CLI" }), "google");
  assert.equal(agentOf({ label: "OpenClaw" }), "openclaw");
  assert.equal(agentOf({ label: "My script" }), null);
});

test("the plugin blocks: only on the hosted cloud, from the public plugin repo", async () => {
  const { CLOUD_MCP_URL, PLUGINS_REPO } = await import("../lib/plugins.ts");
  const cloud = agentSetups(CLOUD_MCP_URL.replace(/\/mcp$/, ""), "smt_TEST");
  assert.deepEqual(cloud.filter((x) => /-plugin$|-extension$/.test(x.id)).map((x) => x.id), ["claude-plugin", "codex-plugin"]);
  const claude = cloud.find((x) => x.id === "claude-plugin")!;
  assert.equal(claude.code, `/plugin marketplace add ${PLUGINS_REPO}\n/plugin install angel-mail@angel-mail`);
  assert.match(claude.steps, /pick angel-mail/);
  assert.equal(cloud.find((x) => x.id === "codex-plugin")!.code, `codex plugin marketplace add ${PLUGINS_REPO}\ncodex plugin add angel-mail@angel-mail`);
  for (const x of cloud) {
    assert.doesNotMatch(x.code, /sterling-mail-plugins/, x.id);
    if (x.id.endsWith("-plugin")) assert.ok(x.signIn && !x.code.includes("smt_TEST"), x.id);
  }
  for (const base of ["https://mail.example.com", "http://localhost:3400", "https://app.angelmail.io.example.com"]) {
    assert.ok(!agentSetups(base, "t").some((x) => x.id.endsWith("-plugin")), base);
  }
});
