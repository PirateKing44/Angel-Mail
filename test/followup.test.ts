import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_REMINDER_SETTINGS as S, cleanSettings, daysAgo, decide, movesToFollowUp, returnsTo, sentAgo, waitingOnText, zoned } from "../lib/remind.ts";

const NY = "America/New_York";
const ny = (y: number, m: number, d: number, h = 0, mi = 0) => zoned(y, m, d, h, mi, NY);
const MINE = new Set(["alex@morganreed.example", "alex.morgan@example.net"]);
const me = { email: "alex@morganreed.example" };
const todd = { email: "drew@patel.example" };
// Another mail app's reminder notes come from an address the server is told about.
process.env.REMINDER_NOTE_SENDERS = "reminder@mailapp.example";
const note = { email: "reminder@mailapp.example" };

test("an 'if no reply' reminder goes to the Follow up folder; 'regardless' goes back to the Inbox", () => {
  assert.equal(S.followUps, "folder");
  assert.equal(returnsTo({ condition: "no_reply" }, S), "followup");
  assert.equal(returnsTo({ condition: "always" }, S), "inbox"); // H on an incoming email: "bring this back on X"
});

test("Settings → Reminders can send follow-ups to the Inbox as before", () => {
  const inbox = cleanSettings({ followUps: "inbox" });
  assert.equal(returnsTo({ condition: "no_reply" }, inbox), "inbox");
  assert.equal(returnsTo({ condition: "always" }, inbox), "inbox");
  // Anything else (old rows without the field, junk) is the default: the folder.
  assert.equal(cleanSettings({}).followUps, "folder");
  assert.equal(cleanSettings({ followUps: "elsewhere" }).followUps, "folder");
});

test("a reply still cancels a waiting follow-up before it can come back", () => {
  const since = ny(2026, 10, 14, 15);
  const msgs = [
    { date: since, fromMe: true, from: me },
    { date: ny(2026, 10, 15, 9), fromMe: false, from: todd },
  ];
  assert.equal(decide({ remindAt: ny(2026, 10, 16, 8), condition: "no_reply", since }, msgs, MINE, ny(2026, 10, 16, 9)), "cancel");
  // Another app's reminder note is not a reply.
  assert.equal(decide({ remindAt: ny(2026, 10, 16, 8), condition: "no_reply", since }, [msgs[0], { date: ny(2026, 10, 16, 8), fromMe: false, from: note }], MINE, ny(2026, 10, 16, 9)), "return");
});

test("rows say how long ago the email went out, in calendar days where Alex is", () => {
  const now = ny(2026, 10, 30, 9);
  assert.equal(daysAgo(ny(2026, 10, 30, 7), now, NY), "today");
  assert.equal(daysAgo(ny(2026, 10, 29, 23, 50), now, NY), "yesterday");
  assert.equal(daysAgo(ny(2026, 10, 27, 15), now, NY), "3 days ago");
  assert.equal(sentAgo(ny(2026, 10, 27, 15), now, NY), "Sent Oct 27 · 3 days ago");
  assert.equal(sentAgo(ny(2025, 12, 30, 15), ny(2026, 1, 2, 9), NY), "Sent Dec 30, 2025 · 3 days ago");
});

test("who hasn't answered: a full name for one, first names for more, never Alex's own inboxes", () => {
  assert.equal(waitingOnText([{ name: "Drew Patel", email: "drew@patel.example" }], MINE), "Drew Patel");
  assert.equal(waitingOnText([{ name: "me", email: "alex@morganreed.example" }, { name: "Dana Ortiz", email: "dana@b.example" }, { name: "", email: "marcus@h.example" }], MINE), "Dana and marcus");
  assert.equal(
    waitingOnText(["A a@x.io", "B b@x.io", "C c@x.io", "D d@x.io"].map((x) => ({ name: x.split(" ")[0], email: x.split(" ")[1] })), MINE),
    "A, B and 2 others",
  );
});

test("the one-time move takes only follow-ups still waiting in the Inbox", () => {
  const since = ny(2026, 10, 14, 15);
  const returnedAt = ny(2026, 10, 16, 8);
  const r = { condition: "no_reply" as const, since, returnedAt, returnedTo: "inbox" as const };
  const sent = { date: since, fromMe: true, from: me };
  assert.equal(movesToFollowUp(r, { inInbox: true, messages: [sent] }, MINE), true);
  // Another app's reminder note in the thread doesn't change that.
  assert.equal(movesToFollowUp(r, { inInbox: true, messages: [sent, { date: returnedAt, fromMe: false, from: note }] }, MINE), true);
  // Not in the Inbox any more, answered, already in the folder, or a "regardless" reminder: left alone.
  assert.equal(movesToFollowUp(r, { inInbox: false, messages: [sent] }, MINE), false);
  assert.equal(movesToFollowUp(r, { inInbox: true, messages: [sent, { date: ny(2026, 10, 17, 9), fromMe: false, from: todd }] }, MINE), false);
  assert.equal(movesToFollowUp({ ...r, returnedTo: "followup" }, { inInbox: true, messages: [sent] }, MINE), false);
  assert.equal(movesToFollowUp({ ...r, condition: "always" }, { inInbox: true, messages: [sent] }, MINE), false);
  // Alex wrote again after it came back: the Inbox cleanup handles that one, not this move.
  assert.equal(movesToFollowUp(r, { inInbox: true, messages: [sent, { date: ny(2026, 10, 19, 10), fromMe: true, from: me }] }, MINE), false);
});

test("runDue sends each kind where it belongs, and the Inbox lifts only Inbox returns to the top", () => {
  const src = readFileSync(new URL("../lib/reminders.ts", import.meta.url), "utf8");
  assert.match(src, /const to = returnsTo\(r, await settingsCache\.get\(r\.owner\)!\);\s*await box\.act\(\[r\.threadId\], to === "followup" \? "followup" : "undone"\);/);
  assert.match(src, /status = 'returned' and returned_to = 'inbox' and returned_at > now\(\) - interval '14 days'/);
});
