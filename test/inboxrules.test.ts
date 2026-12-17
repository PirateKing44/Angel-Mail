import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMailSettings, copiesToFile, DEFAULT_MAIL_SETTINGS, extraSentCopies, inboxWithSent, isSentClutter, marksDoneOnSend } from "../lib/inboxrules.ts";

const H = 3600_000;

test("send and mark done is on by default", () => {
  assert.equal(DEFAULT_MAIL_SETTINGS.sendMarksDone, true);
  assert.deepEqual(cleanMailSettings(undefined), { sendMarksDone: true, sentWith: true, undoSendSeconds: 10 });
  assert.deepEqual(cleanMailSettings({ sendMarksDone: false }), { sendMarksDone: false, sentWith: true, undoSendSeconds: 10 });
  assert.deepEqual(cleanMailSettings({ sendMarksDone: "no" }), { sendMarksDone: true, sentWith: true, undoSendSeconds: 10 });
});

test("the Sent with line is on by default, for settings saved before it too, and can be turned off", () => {
  assert.equal(DEFAULT_MAIL_SETTINGS.sentWith, true);
  assert.equal(cleanMailSettings({ sendMarksDone: false }).sentWith, true); // a row saved before UI.9
  assert.equal(cleanMailSettings({ sentWith: false }).sentWith, false);
  assert.equal(cleanMailSettings({ sentWith: "off" }).sentWith, true);
});

test("a reply marks the conversation done; a new email has nothing to mark", () => {
  const on = { sendMarksDone: true, sentWith: true, undoSendSeconds: 10 };
  assert.equal(marksDoneOnSend(on, { threadId: "t1", delivered: 1 }), true);
  assert.equal(marksDoneOnSend(on, { threadId: undefined, delivered: 1 }), false);
  assert.equal(marksDoneOnSend(on, { threadId: "t1", delivered: 0 }), false, "nothing delivered: leave it where it is");
});

test("the setting can be off, and ⌘⇧Enter still sends and marks done", () => {
  const off = { sendMarksDone: false, sentWith: true, undoSendSeconds: 10 };
  assert.equal(marksDoneOnSend(off, { threadId: "t1", delivered: 2 }), false);
  assert.equal(marksDoneOnSend(off, { threadId: "t1", delivered: 2 }, true), true);
  assert.equal(marksDoneOnSend({ sendMarksDone: true, sentWith: true, undoSendSeconds: 10 }, { threadId: "t1", delivered: 2 }, false), false);
});

test("own copies Gmail left in the Inbox are filed out; Sent-only copies are left alone", () => {
  const copies = [
    { id: "clean", labelIds: ["SENT"] },
    { id: "smtp1", labelIds: ["SENT"] },
    { id: "self", labelIds: ["SENT", "INBOX", "UNREAD"] },
    { id: "other", labelIds: ["INBOX", "CATEGORY_PERSONAL"] },
  ];
  assert.deepEqual(copiesToFile(copies), ["self", "other"]);
  assert.equal(extraSentCopies(copies, "clean"), 2);
  assert.deepEqual(copiesToFile([{ id: "x" }]), []);
});

test("cleanup: Alex's message is the newest one", () => {
  assert.equal(isSentClutter([{ date: 1, fromMe: true }]), true, "a new email the owner started");
  assert.equal(isSentClutter([{ date: 1, fromMe: false }, { date: 2, fromMe: true }]), true, "the owner replied last");
  assert.equal(isSentClutter([{ date: 1, fromMe: true }, { date: 2, fromMe: false }]), false, "they answered");
  assert.equal(isSentClutter([]), false);
});

test("cleanup leaves conversations a reminder brought back", () => {
  const sent = { date: 10 * H, fromMe: true };
  assert.equal(isSentClutter([sent, { date: 12 * H, fromMe: false, reminderNote: true }]), false, "another app's reminder note");
  assert.equal(isSentClutter([sent], 11 * H), false, "our reminder returned it after the owner wrote");
  assert.equal(isSentClutter([{ date: 1 * H, fromMe: true }, { date: 2 * H, fromMe: false, reminderNote: true }, { date: 3 * H, fromMe: true }]), true, "the owner followed up after it came back");
  assert.equal(isSentClutter([sent], 9 * H), true, "returned before the owner's latest message");
});

test("cleanup works on messages in any order", () => {
  assert.equal(isSentClutter([{ date: 5, fromMe: true }, { date: 3, fromMe: false }]), true);
  assert.equal(isSentClutter([{ date: 5, fromMe: false }, { date: 3, fromMe: true }]), false);
});

test("candidates are Inbox conversations that hold a sent message", () => {
  assert.deepEqual(inboxWithSent(["a", "b", "c", "a"], ["c", "a", "z"]), ["a", "c"]);
  assert.deepEqual(inboxWithSent([], ["a"]), []);
});
