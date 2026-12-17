import { tmpdir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
// @ts-expect-error plain JS module shared by the Mac app and the worker
import { CODEX_PREFACE, claudeArgs, claudeStatus, codexArgs, findClaude, readOutput, runClaude, runCodex, codexEnv, runEnv } from "../cli/claude-code.mjs";

test("finds claude where a bare app PATH wouldn't", () => {
  const has = (p: string) => p === "/Users/a/.local/bin/claude";
  assert.equal(findClaude({ PATH: "/usr/bin" }, has, "/Users/a"), "/Users/a/.local/bin/claude");
  assert.equal(findClaude({ CLAUDE_PATH: "/x/claude" }, (p: string) => p === "/x/claude", "/Users/a"), "/x/claude");
  assert.equal(findClaude({ PATH: "" }, () => false, "/Users/a"), null);
});

test("args: no tools, no MCP servers, no saved session, structured output", () => {
  const a = claudeArgs("SYSTEM", { type: "object" });
  assert.deepEqual(a.slice(0, 1), ["-p"]);
  assert.equal(a[a.indexOf("--tools") + 1], "");
  assert.ok(a.includes("--strict-mcp-config") && a.includes("--no-session-persistence"));
  assert.equal(a[a.indexOf("--system-prompt") + 1], "SYSTEM");
  assert.equal(a[a.indexOf("--json-schema") + 1], '{"type":"object"}');
  assert.equal(a[a.indexOf("--output-format") + 1], "json");
});

test("reads Claude Code's answer, and says plainly when it isn't signed in", () => {
  assert.deepEqual(readOutput(JSON.stringify({ is_error: false, structured_output: { body: "Hi", unsure: [] } })), { ok: true, json: { body: "Hi", unsure: [] } });
  assert.deepEqual(readOutput(JSON.stringify({ is_error: false, result: '{"body":"Yo","unsure":[]}' })), { ok: true, json: { body: "Yo", unsure: [] } });
  const auth = readOutput(JSON.stringify({ is_error: true, result: "Failed to authenticate: OAuth session expired" }));
  assert.equal(auth.ok, false);
  assert.match(auth.error, /isn't signed in/);
  assert.equal(readOutput("not json").ok, false);
});

test("runs it with the prompt on stdin", async () => {
  let got = { bin: "", args: [] as string[], stdin: "", opts: {} as { cwd?: string; env?: Record<string, string> } };
  const spawnFn = (bin: string, args: string[], opts: { cwd?: string; env?: Record<string, string> }) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}, stdin: { end: (s: string) => ((got.stdin = s), setTimeout(() => (child.stdout.emit("data", JSON.stringify({ is_error: false, structured_output: { body: "Done", unsure: [] } })), child.emit("close", 0)), 1)) } });
    got = { ...got, bin, args, opts };
    return child;
  };
  const r = await runClaude({ system: "S", prompt: "the email", schema: {} }, { bin: "/bin/claude", spawnFn });
  assert.deepEqual(r, { ok: true, json: { body: "Done", unsure: [] } });
  assert.equal(got.stdin, "the email");
  assert.equal(got.bin, "/bin/claude");
  // Alex's CLAUDE.md and memory are for coding sessions; they never reach a draft.
  assert.equal(got.opts.env?.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
  assert.equal(got.opts.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(got.opts.cwd, tmpdir());
  assert.deepEqual(await runClaude({ system: "", prompt: "", schema: {} }, { bin: null }), { ok: false, error: "Claude Code isn't installed on this Mac (no claude command found)." });
});

test("a run that takes too long is stopped and marked timed out", async () => {
  let killed = false;
  const spawnFn = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => (killed = true), stdin: { end() {} } });
  const r = await runClaude({ system: "", prompt: "", schema: {} }, { bin: "/bin/claude", spawnFn, timeoutMs: 20 });
  assert.equal(killed, true);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
});

test("codex: read-only sandbox, no user config or rules, nothing saved; the answer comes from its file", async () => {
  const a = codexArgs("/tmp/x", "");
  for (const f of ["--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check"]) assert.ok(a.includes(f), f);
  assert.equal(a[a.indexOf("--sandbox") + 1], "read-only");
  // NV1: read-only still reads every file, so no shell and no other tool either.
  const off = a.flatMap((x: string, i: number) => (x === "--disable" ? [a[i + 1]] : []));
  for (const f of ["shell_tool", "unified_exec", "view_image", "apps", "plugins"]) assert.ok(off.includes(f), f);
  const env = codexEnv({ HOME: "/h", PATH: "/bin", CODEX_HOME: "/c", ANGEL_WORKER_TOKEN: "smw_x", ANTHROPIC_API_KEY: "k", DATABASE_URL: "d", AWS_SECRET_ACCESS_KEY: "s" });
  assert.deepEqual(Object.keys(env).sort(), ["CODEX_HOME", "HOME", "PATH"]);
  assert.equal("ANGEL_MAIL_TOKEN" in runEnv({ ANGEL_MAIL_TOKEN: "smt_x", STERLING_WORKER_TOKEN: "y", HOME: "/h" }), false);
  assert.equal(a[a.indexOf("--output-schema") + 1], "/tmp/x/schema.json");
  assert.equal(a.includes("-m"), false);
  assert.equal(codexArgs("/tmp/x", "gpt-5.6-sol")[codexArgs("/tmp/x", "gpt-5.6-sol").indexOf("-m") + 1], "gpt-5.6-sol");
  let stdin = "";
  const { writeFileSync } = await import("node:fs");
  const spawnFn = (_bin: string, args: string[], opts: { env?: Record<string, string> }) => {
    // Codex gets only what it needs to run (codexEnv); Claude Code's switches mean nothing to it.
    assert.equal(opts.env?.CLAUDE_CODE_DISABLE_CLAUDE_MDS, undefined);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}, stdin: { end: (s: string) => ((stdin = s), setTimeout(() => (writeFileSync(args[args.indexOf("-o") + 1], '{"body":"Hi","unsure":[]}'), child.emit("close", 0)), 1)) } });
    return child;
  };
  const r = await runCodex({ system: "SYS", prompt: "the email", schema: { type: "object" } }, { bin: "/bin/codex", spawnFn, features: new Set(["shell_tool"]) });
  assert.deepEqual(r, { ok: true, json: { body: "Hi", unsure: [] } });
  // Who is asking comes first (the app's own agent rule in ~/.codex/AGENTS.md), then the instructions.
  assert.ok(stdin.startsWith(`${CODEX_PREFACE}\n\nSYS\n\n`), stdin.slice(0, 80));
  assert.match(stdin, /the email$/);
  assert.deepEqual(await runCodex({ system: "", prompt: "", schema: {} }, { bin: null }), { ok: false, error: "Codex isn't installed on this Mac (no codex command found)." });
});

test("claude status: signed in and the plan, never the account", () => {
  const exec = (_b: string, args: string[]) => (args[0] === "--version" ? "2.3.1 (Claude Code)" : JSON.stringify({ loggedIn: true, subscriptionType: "max", email: "x@y.com" }));
  assert.deepEqual(claudeStatus("/bin/claude", exec), { installed: true, signedIn: true, plan: "max", version: "2.3.1" });
  assert.deepEqual(claudeStatus(null), { installed: false, signedIn: null, plan: "", version: "" });
  const broken = (_b: string, args: string[]) => {
    if (args[0] === "auth") throw new Error("no");
    return "2.3.1";
  };
  assert.equal(claudeStatus("/bin/claude", broken).signedIn, null);
});
