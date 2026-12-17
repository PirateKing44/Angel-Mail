import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EVERYWHERE, SCOPE_CHOICES, isScope, scopeChoices, scopeLabel, scopeOf, searchHint, searchParams, searchTitle } from "../lib/searchscope.ts";
import { FOLDERS } from "../lib/types.ts";

test("a search starts in the folder that is open", () => {
  assert.equal(scopeOf("spam"), "spam");
  assert.equal(scopeOf("done"), "done");
  assert.equal(scopeOf("inbox"), "inbox");
  assert.equal(scopeOf("trash"), "trash");
  assert.equal(scopeOf("starred"), "starred");
  assert.equal(scopeOf("all"), "all");
});

test("Reminders search All Mail, Scheduled searches Drafts", () => {
  assert.equal(scopeOf("reminders"), "all");
  assert.equal(scopeOf("scheduled"), "drafts");
});

test("every folder starts a scope the server accepts", () => {
  for (const f of FOLDERS) assert.ok(isScope(scopeOf(f.id)), f.id);
  assert.ok(isScope(EVERYWHERE));
  assert.ok(!isScope("reminders"));
  assert.ok(!isScope("nowhere"));
});

test("the chips: the standard ones, with the open folder first when it isn't one", () => {
  assert.deepEqual(scopeChoices("spam"), SCOPE_CHOICES);
  assert.deepEqual(scopeChoices("starred"), ["starred", ...SCOPE_CHOICES]);
  assert.deepEqual(scopeChoices("all"), ["all", ...SCOPE_CHOICES]);
  assert.deepEqual(SCOPE_CHOICES, ["inbox", "done", "sent", "spam", "trash", "everywhere"]);
});

test("what /api/threads is asked for", () => {
  assert.deepEqual(searchParams("spam"), { folder: "spam", everywhere: false });
  assert.deepEqual(searchParams("done"), { folder: "done", everywhere: false });
  assert.deepEqual(searchParams(EVERYWHERE), { folder: "all", everywhere: true });
});

test("the words", () => {
  assert.equal(scopeLabel("done"), "Done");
  assert.equal(scopeLabel("all"), "All Mail");
  assert.equal(scopeLabel(EVERYWHERE), "Everywhere");
  assert.equal(searchTitle("invoice", "spam"), "“invoice” in Spam");
  assert.equal(searchTitle("invoice", EVERYWHERE), "“invoice” everywhere");
  assert.equal(searchHint("done"), "Press Enter to search Done.");
  assert.match(searchHint(EVERYWHERE), /Spam and Trash too/);
});

test("the iPhone app offers the same chips in the same order", () => {
  const swift = readFileSync(new URL("../ios/SterlingMail/API/Models.swift", import.meta.url), "utf8");
  const m = swift.match(/static let choices: \[SearchScope\] = \[([^\]]*)\]/);
  assert.ok(m, "SearchScope.choices in Models.swift");
  const ids = m[1].split(",").map((s) => s.trim().replace(/^\./, "")).map((s) => (s === "everywhere" ? s : s.replace(/^folder\(\.(\w+)\)$/, "$1")));
  assert.deepEqual(ids, SCOPE_CHOICES);
});
