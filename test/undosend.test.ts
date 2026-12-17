import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanUndoSeconds, DEFAULT_UNDO_SEND, holdSend, UNDO_SEND_CHOICES, undoSendLabel } from "../lib/undosend.ts";
import { cleanMailSettings } from "../lib/inboxrules.ts";

// A clock the test moves by hand.
function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    set: (fn: () => void, ms: number) => (due.set(next, { at: now + ms, fn }), next++),
    clear: (h: unknown) => void due.delete(h as number),
    advance(ms: number) {
      now += ms;
      for (const [h, t] of [...due]) if (t.at <= now) (due.delete(h), t.fn());
    },
    pending: () => due.size,
  };
}

test("undo send waits 10 seconds unless set otherwise, and only takes the offered choices", () => {
  assert.equal(DEFAULT_UNDO_SEND, 10);
  assert.deepEqual([...UNDO_SEND_CHOICES], [0, 5, 10, 20, 30]);
  assert.equal(cleanUndoSeconds(undefined), 10);
  assert.equal(cleanUndoSeconds(0), 0);
  assert.equal(cleanUndoSeconds(30), 30);
  assert.equal(cleanUndoSeconds(7), 10);
  assert.equal(cleanUndoSeconds("20"), 10);
  assert.equal(cleanMailSettings({ sendMarksDone: false }).undoSendSeconds, 10); // a row saved before UI.10
  assert.equal(cleanMailSettings({ undoSendSeconds: 0 }).undoSendSeconds, 0);
  assert.equal(undoSendLabel(0), "Off");
  assert.equal(undoSendLabel(5), "5 seconds");
});

test("a held email goes once the wait is over", () => {
  const t = fakeTimers();
  let sent = 0;
  const h = holdSend(10_000, () => sent++, t);
  t.advance(9_999);
  assert.equal(sent, 0);
  assert.equal(h.state(), "waiting");
  t.advance(1);
  assert.equal(sent, 1);
  assert.equal(h.state(), "sent");
  assert.equal(h.cancel(), false); // too late to take it back
  h.now();
  assert.equal(sent, 1);
});

test("undo inside the wait stops it for good", () => {
  const t = fakeTimers();
  let sent = 0;
  const h = holdSend(10_000, () => sent++, t);
  t.advance(4_000);
  assert.equal(h.cancel(), true);
  assert.equal(h.state(), "cancelled");
  assert.equal(t.pending(), 0);
  t.advance(60_000);
  h.now();
  assert.equal(sent, 0);
  assert.equal(h.cancel(), false);
});

test("send now goes at once and only once", () => {
  const t = fakeTimers();
  let sent = 0;
  const h = holdSend(10_000, () => sent++, t);
  h.now();
  h.now();
  t.advance(20_000);
  assert.equal(sent, 1);
  assert.equal(h.cancel(), false);
});
