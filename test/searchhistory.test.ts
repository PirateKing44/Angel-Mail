import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_RECENT_SEARCHES, rememberSearch } from "../lib/searchhistory.ts";

test("recent searches live only in the active session's state", () => {
  let recent: string[] = [];
  recent = rememberSearch(recent, "  proposal from sam@example.com  ");
  recent = rememberSearch(recent, "invoice");
  assert.deepEqual(recent, ["invoice", "proposal from sam@example.com"]);
  assert.deepEqual(rememberSearch(recent, "invoice"), recent);
  assert.deepEqual(rememberSearch(recent, "   "), recent);
});

test("recent searches are limited", () => {
  let recent: string[] = [];
  for (let n = 0; n < MAX_RECENT_SEARCHES + 3; n++) recent = rememberSearch(recent, `query ${n}`);
  assert.equal(recent.length, MAX_RECENT_SEARCHES);
  assert.deepEqual(recent, ["query 10", "query 9", "query 8", "query 7", "query 6", "query 5", "query 4", "query 3"]);
});
