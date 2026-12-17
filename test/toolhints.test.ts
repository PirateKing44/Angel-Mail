import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOL_HINTS } from "../lib/toolhints.ts";
import { readFileSync } from "node:fs";

// The tool names in lib/agent.ts and lib/skilltools.ts, read from the source (lib/agent.ts is
// server-only and can't be imported here).
function toolNames(): string[] {
  const names = new Set<string>();
  for (const f of ["lib/agent.ts", "lib/skilltools.ts"]) {
    for (const m of readFileSync(f, "utf8").matchAll(/^\s+name: "([a-z_]+)",$/gm)) names.add(m[1]);
  }
  return [...names].sort();
}

test("every MCP tool has a title and all four safety hints, and every entry is a tool (PL.1)", () => {
  const tools = toolNames();
  assert.ok(tools.length >= 25, `found ${tools.length} tools`);
  assert.deepEqual(Object.keys(TOOL_HINTS).sort(), tools);
  for (const [name, h] of Object.entries(TOOL_HINTS)) {
    assert.ok(h.title && h.title.length <= 60, `${name} title`);
    for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint", "idempotentHint"] as const) assert.equal(typeof h[k], "boolean", `${name} ${k}`);
    if (h.readOnlyHint) assert.equal(h.destructiveHint, false, `${name}: a read can't be destructive`);
  }
});

test("only sending is destructive or reaches outside the mailbox; reads are marked read-only", () => {
  const destructive = Object.entries(TOOL_HINTS).filter(([, h]) => h.destructiveHint).map(([n]) => n);
  const open = Object.entries(TOOL_HINTS).filter(([, h]) => h.openWorldHint).map(([n]) => n);
  assert.deepEqual(destructive, ["send_approved_email"]);
  assert.deepEqual(open, ["send_approved_email"]);
  for (const n of ["search_mail", "get_thread", "list_accounts", "get_read_status", "list_my_drafts", "wait_for_review"]) assert.equal(TOOL_HINTS[n].readOnlyHint, true, n);
  for (const n of ["create_draft", "request_send", "triage", "propose_actions", "revise_draft"]) assert.equal(TOOL_HINTS[n].readOnlyHint, false, n);
});
