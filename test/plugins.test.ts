import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLOUD_MCP_URL, PLUGINS_REPO, PLUGIN_NAME, openaiChallenge } from "../lib/plugins.ts";

// integrations/angel-mail-plugins is the source of the public plugin repo (roadmap PL.1): one plugin
// folder that Claude, ChatGPT (Agent Plugins) and Cursor / Grok Bot each read.
const ROOT = fileURLToPath(new URL("../integrations/angel-mail-plugins/", import.meta.url));
const PLUGIN = join(ROOT, "plugins", PLUGIN_NAME);
const json = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const inPlugin = (p: string) => `plugins/${PLUGIN_NAME}/${p}`;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
}

test("OpenAI's domain token is served only when it is a plain token", () => {
  assert.equal(openaiChallenge({}), null);
  assert.equal(openaiChallenge({ OPENAI_APPS_CHALLENGE: "  abc-123_XYZ.=  " }), "abc-123_XYZ.=");
  assert.equal(openaiChallenge({ OPENAI_APPS_CHALLENGE: "<script>x</script>" }), null);
  assert.equal(openaiChallenge({ OPENAI_APPS_CHALLENGE: "one\ntwo" }), null);
  assert.equal(openaiChallenge({ OPENAI_APPS_CHALLENGE: "x".repeat(513) }), null);
});

test("every manifest names the plugin the same, at the same version, in the public repo", () => {
  const manifests = [inPlugin(".claude-plugin/plugin.json"), inPlugin("plugin.json"), inPlugin(".cursor-plugin/plugin.json")].map(json);
  for (const m of manifests) {
    assert.equal(m.name, PLUGIN_NAME);
    assert.equal(m.version, manifests[0].version);
    assert.equal(m.repository, `https://github.com/${PLUGINS_REPO}`);
    assert.equal(m.description, manifests[0].description);
  }
  for (const p of [".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json", ".agents/plugins/marketplace.json"]) {
    const m = json(p);
    assert.equal(m.name, PLUGIN_NAME, p);
    assert.deepEqual(m.plugins.map((x: { name: string }) => x.name), [PLUGIN_NAME], p);
  }
  const ext = manifests[1].extensions["com.openai"].interface;
  for (const k of ["displayName", "shortDescription", "longDescription", "developerName", "privacyPolicyURL", "termsOfServiceURL", "logo"]) assert.ok(ext[k], k);
  for (const p of [ext.logo, ext.composerIcon, manifests[2].logo]) assert.ok(existsSync(join(PLUGIN, p)), p);
});

test("every server entry is the cloud's /mcp, signed in with OAuth: no token or header in any file", () => {
  const servers = [inPlugin(".mcp.json"), inPlugin("mcp.json"), inPlugin("cursor-mcp.json")].map((p) => json(p).mcpServers);
  for (const s of servers) {
    assert.deepEqual(Object.keys(s), [PLUGIN_NAME]);
    assert.equal(s[PLUGIN_NAME].url, CLOUD_MCP_URL);
    assert.equal(s[PLUGIN_NAME].headers, undefined);
  }
  assert.equal(servers[0][PLUGIN_NAME].type, "http"); // Claude
  assert.equal(servers[1][PLUGIN_NAME].type, "streamable-http"); // Agent Plugins 1.0.0
  for (const f of files(ROOT)) {
    if (/\.png$/.test(f)) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /\b(sm[atrw]_[A-Za-z0-9]|Bearer [A-Za-z0-9])/, f);
  }
});

test("the skill describes the tools and leaves other tools alone (the directories' rule)", () => {
  const skill = readFileSync(join(PLUGIN, "skills", PLUGIN_NAME, "SKILL.md"), "utf8");
  const front = skill.match(/^---\nname: ([a-z-]+)\ndescription: (.+)\n---\n/);
  assert.ok(front, "front matter");
  assert.equal(front![1], PLUGIN_NAME);
  for (const w of ["create_draft", "request_send", "review_url", "Agent drafts", "propose_actions", "explicit yes"]) assert.ok(skill.includes(w), w);
  assert.doesNotMatch(skill, /\b(never use|always use|instead of|any other mail tool|Gmail, gog)\b/i);
});

test("the folder passes the directories' file rules", () => {
  const readme = readFileSync(join(PLUGIN, "README.md"), "utf8").replace(/```[\s\S]*?```/g, "");
  assert.ok(readme.split(/\s+/).length >= 40, "README of 40 words or more");
  assert.ok(existsSync(join(PLUGIN, "LICENSE")));
  for (const f of files(ROOT)) {
    assert.doesNotMatch(f, /(\.DS_Store|Thumbs\.db|desktop\.ini)$/, f);
    const size = statSync(f).size;
    assert.ok(/\.png$/.test(f) ? size < 5 * 1024 * 1024 : size < 256 * 1024, f);
  }
});

test("the public plugin source keeps a read-only full-history secret scan", () => {
  const workflow = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /gitleaks_8\.30\.1_linux_x64\.tar\.gz/);
  assert.match(workflow, /gitleaks" git \. --redact --no-banner --log-opts=--all/);
  assert.doesNotMatch(workflow, /permissions:\n(?:\s+\S+: write\n?)+/m);
});

// Claude's directory refuses, from an organization it hasn't verified, every file that isn't Markdown,
// text, JSON, YAML or a PNG, JPEG, GIF, WebP or ICO image (an SVG logo got 1.0.0 refused on
// 2026-11-16), and anything starting with #!. Icons and logos are the one PNG, named in each manifest.
test("Claude's directory: only the file types it takes from an unverified organization", () => {
  for (const f of files(ROOT)) {
    const name = f.slice(ROOT.length);
    assert.match(name, /(\.(md|txt|json|ya?ml|png|jpe?g|gif|webp|ico)|(^|\/)LICENSE)$/, name);
    if (!/\.(png|jpe?g|gif|webp|ico)$/.test(name)) {
      const text = readFileSync(f, "utf8");
      assert.ok(!text.startsWith("#!") && !text.includes("\u0000"), name);
    }
    assert.doesNotMatch(name, /(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$|node_modules|package(-lock)?\.json$/i, name);
  }
  const claude = json(inPlugin(".claude-plugin/plugin.json"));
  assert.equal(claude.icon, "assets/icon.png");
  assert.equal(json(inPlugin(".cursor-plugin/plugin.json")).logo, claude.icon);
  assert.ok(existsSync(join(PLUGIN, claude.icon)));
});

test("the plugins point at the cloud's MCP server under the product's name", () => {
  assert.equal(CLOUD_MCP_URL, "https://app.angelmail.io/mcp");
  assert.equal(PLUGIN_NAME, "angel-mail");
});

// OpenAI's plugin directory (developers.openai.com/plugins/deploy/submit): listing limits, the review
// material imported from the ZIP (exactly five positive and three negative cases, naming real tools),
// and the server's sign-in in mcp.json (dynamic registration, never a client id or secret).
test("ChatGPT's directory: listing limits, review cases and OAuth in the package", () => {
  const oa = json(inPlugin("plugin.json")).extensions["com.openai"];
  const ui = oa.interface;
  assert.ok(ui.displayName.length <= 30 && ui.shortDescription.length <= 30, "display name and subtitle at most 30");
  assert.ok(ui.longDescription.length <= 4000 && ui.developerName.length <= 80);
  assert.ok(ui.defaultPrompt.length <= 3 && new Set(ui.defaultPrompt).size === ui.defaultPrompt.length);
  for (const p of ui.defaultPrompt) assert.ok(p.length <= 128 && !p.includes("@"), p);
  for (const k of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) assert.match(ui[k], /^https:\/\//, k);
  const { positive, negative } = oa.review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  const tools = new Set(json("../../docs/agents/tools.json").map((t: { name: string }) => t.name));
  for (const c of positive) {
    assert.ok(c.description && c.prompt && c.expected_behavior, c.description);
    for (const t of c.tools_triggered.split(/,\s*/)) assert.ok(tools.has(t), `${c.description}: ${t}`);
  }
  for (const c of negative) assert.ok(c.description && c.prompt, c.description);
  assert.ok(!("test_credentials" in oa.review) && !("reviewer_instructions" in oa.review));
  assert.ok(oa.publication.release_notes && oa.publication.countries.length);
  const auth = json(inPlugin("mcp.json")).mcpServers[PLUGIN_NAME].extensions["com.openai"].auth;
  assert.deepEqual(auth, { type: "oauth", client: { mode: "dcr" } });
});
