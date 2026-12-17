import assert from "node:assert/strict";
import { test } from "node:test";
import { parseThreadData, type ThreadData } from "../lib/thread-data.ts";

const thread = { id: "thread-1", subject: "Quarterly plan", messages: [], starred: false, inInbox: true, unread: true };

test("thread responses keep the conversation separate from read status and reminders", () => {
  const value: ThreadData = {
    thread,
    status: { "message-1": { trackedId: "track-1", sentAt: 1000, recipients: [], opens: [], clicks: [], copies: [] } },
    reminder: { id: "rem-1", status: "pending", at: 2000, condition: "no_reply", auto: false, since: 1000, returnedAt: null },
  };
  assert.deepEqual(parseThreadData(value), value);
  assert.deepEqual(parseThreadData({ thread }), { thread, status: {}, reminder: null });
});

test("an incomplete response fails before the proposal preview reads messages", () => {
  for (const value of [null, thread, { status: {}, reminder: null }, { thread: {} }, { thread: { ...thread, messages: "not an array" } }]) {
    assert.throws(() => parseThreadData(value), /Couldn't load this conversation/);
  }
});
