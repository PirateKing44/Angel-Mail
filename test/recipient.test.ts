import { test } from "node:test";
import assert from "node:assert/strict";
import { moveRecipient, openQuote, personText, textPeople } from "../lib/recipient.ts";

test("a bubble turns into editable text and reads back the same", () => {
  for (const p of [
    { name: "Jordan Lee", email: "jordan@example.com" },
    { name: "Lee, Jordan", email: "jordan@example.com" },
    { name: "", email: "sam@x.io" },
  ]) {
    assert.deepEqual(textPeople(personText(p)), [p]);
  }
  assert.equal(personText({ name: "Jordan Lee", email: "j@x.com" }), "Jordan Lee <j@x.com>");
  assert.equal(personText({ name: "Lee, Jordan", email: "j@x.com" }), '"Lee, Jordan" <j@x.com>');
});

test("typed text splits outside quotes and keeps typos for the red bubble", () => {
  assert.deepEqual(textPeople('"Lee, Jordan" <J@X.com>; sam@x.io, not-an-address\nPriya <p@n.co>'), [
    { name: "Lee, Jordan", email: "j@x.com" },
    { name: "", email: "sam@x.io" },
    { name: "", email: "not-an-address" },
    { name: "Priya", email: "p@n.co" },
  ]);
  assert.deepEqual(textPeople(" , ;"), []);
});

test("a comma inside an open quote does not end the entry", () => {
  assert.equal(openQuote('"Lee'), true);
  assert.equal(openQuote('"Lee, Jordan" <'), false);
});

test("a bubble dragged to another field moves there, once", () => {
  const a = { name: "Ana", email: "ana@example.com" };
  const b = { name: "Ben", email: "ben@example.com" };
  const c = { name: "", email: "cy@example.com" };
  const r = { to: [a, b], cc: [c], bcc: [] };
  // To → Bcc, to the end
  assert.deepEqual(moveRecipient(r, "ben@example.com", "to", "bcc"), { to: [a], cc: [c], bcc: [b] });
  // To → Cc, before the first bubble; the address matches whatever its case
  assert.deepEqual(moveRecipient(r, "ANA@example.com", "to", "cc", 0), { to: [b], cc: [a, c], bcc: [] });
  // Untouched fields keep their own list
  const moved = moveRecipient(r, "cy@example.com", "cc", "to", 1);
  assert.deepEqual(moved.to, [a, c, b]);
  assert.equal(moved.bcc, r.bcc);
  // Already there: no second bubble, the one dragged takes its place
  const twice = { to: [a], cc: [], bcc: [b, { name: "", email: "ana@example.com" }] };
  assert.deepEqual(moveRecipient(twice, "ana@example.com", "to", "bcc", 0), { to: [], cc: [], bcc: [a, b] });
  // An index past the end is the end
  assert.deepEqual(moveRecipient(r, "cy@example.com", "cc", "to", 9).to, [a, b, c]);
});

test("a bubble dragged within its field changes places; nothing else is a change", () => {
  const a = { name: "Ana", email: "ana@example.com" };
  const b = { name: "Ben", email: "ben@example.com" };
  const c = { name: "Cy", email: "cy@example.com" };
  const r = { to: [a, b, c], cc: [], bcc: [] };
  assert.deepEqual(moveRecipient(r, "ana@example.com", "to", "to", 3).to, [b, c, a]);
  assert.deepEqual(moveRecipient(r, "ana@example.com", "to", "to", 2).to, [b, a, c]);
  assert.deepEqual(moveRecipient(r, "cy@example.com", "to", "to", 0).to, [c, a, b]);
  // Dropped just before or after itself: the same object, so the draft isn't touched
  assert.equal(moveRecipient(r, "ben@example.com", "to", "to", 1), r);
  assert.equal(moveRecipient(r, "ben@example.com", "to", "to", 2), r);
  // Not in that field
  assert.equal(moveRecipient(r, "ana@example.com", "cc", "bcc"), r);
});
