import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain ESM module of the Mac app, no types
import { hermesConfig, installedName, isInstalled, removeHermes, install } from "../desktop/agents.mjs";

const URL_ = "https://mail.example.com/mcp";
const tok = "smt_" + "x".repeat(40);

test("Hermes: appends a marked block when there are no MCP servers yet", () => {
  const out = hermesConfig("model: x\n", URL_, tok);
  assert.match(out, /^model: x\n\n# angel-mail:begin\nmcp_servers:\n {2}angel-mail:\n {4}url: https:\/\/mail\.example\.com\/mcp\n/);
  assert.ok(out.endsWith("# angel-mail:end\n"));
  assert.equal(removeHermes(out).trim(), "model: x");
});

test("Hermes: adds under an existing mcp_servers and leaves the others", () => {
  const before = "mcp_servers:\n  other:\n    url: https://example.com/mcp\nmodel: x\n";
  const out = hermesConfig(before, URL_, tok);
  assert.equal(out.match(/^mcp_servers:/gm)!.length, 1);
  assert.match(out, /^ {2}# angel-mail:begin\n {2}angel-mail:\n/m);
  assert.match(out, /other:\n {4}url: https:\/\/example\.com\/mcp/);
  assert.equal(removeHermes(out), before);
});

test("Hermes: installing again replaces the old block (new token), never a second one", () => {
  const once = hermesConfig("model: x\n", URL_, "smt_" + "a".repeat(40));
  const twice = hermesConfig(once, URL_, tok);
  assert.equal(twice.match(/angel-mail:begin/g)!.length, 1);
  assert.ok(twice.includes(tok) && !twice.includes("a".repeat(40)));
});

test("Hermes: a block written before N.1c (sterling-mail markers) is replaced, keeping its server name", () => {
  const old = "model: x\n\n# sterling-mail:begin\nmcp_servers:\n  sterling-mail:\n    url: https://old\n# sterling-mail:end\n";
  assert.equal(removeHermes(old).trim(), "model: x");
  const out = hermesConfig(old, URL_, tok, "sterling-mail");
  assert.doesNotMatch(out, /sterling-mail:begin|https:\/\/old/);
  assert.match(out, /# angel-mail:begin\nmcp_servers:\n {2}sterling-mail:\n {4}url: https:\/\/mail\.example\.com\/mcp\n/);
});

test("Hermes: a one-line mcp_servers is left alone", () => {
  assert.throws(() => hermesConfig("mcp_servers: {}\n", URL_, tok), /by hand/);
});

test("isInstalled reads each agent's own config", () => {
  const home = mkdtempSync(join(tmpdir(), "sm-agents-"));
  const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.HOME = home;
  delete process.env.CODEX_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    for (const id of ["claude", "codex", "google", "hermes"]) assert.equal(isInstalled(id), false, id);
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { "sterling-mail": { type: "http", url: URL_ } } }));
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex/config.toml"), `[mcp_servers.sterling-mail]\nurl = "${URL_}"\n`);
    mkdirSync(join(home, ".gemini"));
    writeFileSync(join(home, ".gemini/settings.json"), JSON.stringify({ mcpServers: { "sterling-mail": { httpUrl: URL_ } } }));
    mkdirSync(join(home, ".hermes"));
    writeFileSync(join(home, ".hermes/config.yaml"), hermesConfig("", URL_, tok, "sterling-mail"));
    // Set up before N.1c: found under the old key, which a new setup keeps (step 2 offers the rename).
    for (const id of ["claude", "codex", "google", "hermes"]) assert.equal(isInstalled(id), true, id);
    for (const id of ["claude", "codex", "google", "hermes"]) assert.equal(installedName(id), "sterling-mail", id);
    // New connections: angel-mail.
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { "angel-mail": { type: "http", url: URL_ } } }));
    writeFileSync(join(home, ".codex/config.toml"), `[mcp_servers.angel-mail]\nurl = "${URL_}"\n`);
    writeFileSync(join(home, ".gemini/settings.json"), JSON.stringify({ mcpServers: { "angel-mail": { httpUrl: URL_ } } }));
    writeFileSync(join(home, ".hermes/config.yaml"), hermesConfig("", URL_, tok));
    for (const id of ["claude", "codex", "google", "hermes"]) assert.equal(installedName(id), "angel-mail", id);
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

test("install refuses a missing or malformed token, and unknown agents", async () => {
  await assert.rejects(install("claude", { url: URL_, token: "" }), /Missing token/);
  await assert.rejects(install("hermes", { url: URL_, token: "Bearer nope" }), /Missing token/);
  await assert.rejects(install("cursor", { url: URL_, token: tok }), /Unknown agent/);
});
