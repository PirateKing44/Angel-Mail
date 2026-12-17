import { test } from "node:test";
import assert from "node:assert/strict";
import { DONE_MS, FAIL_MS, IDLE, MIN_VISIBLE_MS, SHOW_AFTER_MS, finish, nextWake, settle, showsBusy, start } from "../lib/busy.ts";

test("fast work never shows the envelope", () => {
  let s = start(IDLE, 0);
  assert.equal(s.phase, "idle");
  assert.equal(nextWake(s, 0), SHOW_AFTER_MS);
  s = finish(s, 120, true);
  assert.deepEqual(s, IDLE);
  // A fast failure leaves it to the toast too.
  s = finish(start(IDLE, 0), 50, false);
  assert.deepEqual(s, IDLE);
});

test("slow work shows after the delay and stays at least the minimum", () => {
  let s = settle(start(IDLE, 0), SHOW_AFTER_MS);
  assert.equal(s.phase, "working");
  assert.equal(s.shownAt, SHOW_AFTER_MS);
  // Finishes 100 ms after showing: keeps working until the minimum is up.
  s = finish(s, SHOW_AFTER_MS + 100, true);
  assert.equal(s.phase, "working");
  assert.equal(nextWake(s, SHOW_AFTER_MS + 100), MIN_VISIBLE_MS - 100);
  s = settle(s, SHOW_AFTER_MS + MIN_VISIBLE_MS);
  assert.equal(s.phase, "done");
  s = settle(s, SHOW_AFTER_MS + MIN_VISIBLE_MS + DONE_MS);
  assert.deepEqual(s, IDLE);
});

test("a timer that fires late still counts from when it should have shown", () => {
  const s = settle(start(IDLE, 0), 900);
  assert.equal(s.phase, "working");
  assert.equal(s.shownAt, SHOW_AFTER_MS);
});

test("any failure in the stretch ends in a wobble", () => {
  let s = start(start(IDLE, 0), 10);
  s = settle(s, 400);
  s = finish(s, 500, false);
  assert.equal(s.phase, "working"); // the other request is still going
  s = finish(s, 2000, true);
  assert.equal(s.phase, "failed");
  assert.equal(nextWake(s, 2000), FAIL_MS);
  assert.deepEqual(settle(s, 2000 + FAIL_MS), IDLE);
});

test("new work during the check pop goes straight back to working", () => {
  let s = settle(start(IDLE, 0), 400);
  s = finish(s, 1000, true);
  assert.equal(s.phase, "done");
  s = start(s, 1100);
  assert.equal(s.phase, "working");
  assert.equal(s.failed, false);
  s = finish(s, 1200, true);
  assert.equal(s.phase, "working");
  assert.equal(settle(s, 1100 + MIN_VISIBLE_MS).phase, "done");
});

test("changes show it, reads only when asked", () => {
  assert.equal(showsBusy("POST", undefined), true);
  assert.equal(showsBusy("delete", undefined), true);
  assert.equal(showsBusy(undefined, undefined), false);
  assert.equal(showsBusy("GET", true), true);
  assert.equal(showsBusy("POST", false), false);
});
