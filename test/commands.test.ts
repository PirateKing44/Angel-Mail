import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS, KEYMAP, keyName, onSpam, paletteCommands } from "../components/commands.ts";

const ids = (q: string, conversation: boolean, spam: boolean) => paletteCommands(q, { conversation, spam }).map((c) => c.id);

test("⌘K on a conversation in Spam offers Mark as Not Spam first, and not Mark as Spam", () => {
  for (const q of ["spam", "not spam", "unspam", "junk"]) assert.equal(ids(q, true, true)[0], "notSpam", q);
  assert.equal(ids("", true, true)[0], "notSpam");
  assert.ok(!ids("", true, true).includes("spam"));
  assert.ok(ids("spam", true, true).includes("goSpam"));
});

test("anywhere else ⌘K offers Mark as Spam only", () => {
  assert.equal(ids("spam", true, false)[0], "spam");
  assert.ok(!ids("", true, false).includes("notSpam"));
  assert.ok(!ids("", false, false).includes("notSpam"));
  assert.equal(ids("", true, false)[0], "done");
});

test("⌘⇧1 and Mark not Done take mail out of Spam; nothing else changes", () => {
  const key = (k: string) => KEYMAP[keyName({ key: k, metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })];
  for (const k of ["1", "!"]) {
    assert.equal(onSpam(key(k), true), "notSpam");
    assert.equal(onSpam(key(k), false), "spam");
  }
  assert.equal(onSpam("undone", true), "notSpam");
  assert.equal(onSpam("undone", false), "undone");
  for (const c of COMMANDS) if (c.id !== "spam" && c.id !== "undone") assert.equal(onSpam(c.id, true), c.id);
});
