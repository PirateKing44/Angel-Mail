import { test } from "node:test";
import assert from "node:assert/strict";
import type { Facts } from "../lib/habits.ts";
import { contactFromFacts, contactsFromHabits, highlight, matchContacts, matchTier, mergeContacts } from "../lib/contacts.ts";

const NOW = Date.parse("2026-11-02T12:00:00Z");
const DAY = 86400_000;
const facts = (email: string, more: Partial<Facts> = {}): Facts => ({
  email,
  name: "",
  domain: email.split("@")[1],
  listId: "",
  threads: 0,
  received: 0,
  opened: 0,
  repliedThreads: 0,
  archivedUnread: 0,
  starredThreads: 0,
  labelledThreads: 0,
  sentTo: 0,
  nudges: 0,
  unanswered: 0,
  replyMs: [],
  unsubscribable: false,
  lastAt: 0,
  ...more,
});

test("people the owner writes to rank above people who only write in", () => {
  const list = contactsFromHabits(
    [
      facts("reader@example.com", { name: "Only Reads", threads: 6, received: 8, opened: 8, lastAt: NOW - DAY }),
      facts("jordan@example.com", { name: "Jordan Lee", sentTo: 3, repliedThreads: 2, threads: 2, received: 2, opened: 2, lastAt: NOW - 3 * DAY }),
      facts("old@example.com", { name: "Old Friend", sentTo: 3, repliedThreads: 2, threads: 2, received: 2, opened: 2, lastAt: NOW - 200 * DAY }),
    ],
    NOW,
  );
  assert.deepEqual(
    list.map((c) => c.email),
    ["jordan@example.com", "old@example.com", "reader@example.com"],
  );
});

test("lists and no-reply senders are left out unless the owner wrote to them", () => {
  assert.equal(contactFromFacts(facts("news@shop.example", { listId: "shop.example", received: 9 }), NOW), null);
  assert.equal(contactFromFacts(facts("no-reply@bank.example", { received: 4 }), NOW), null);
  assert.equal(contactFromFacts(facts("noreply@bank.example", { received: 4 }), NOW), null);
  assert.equal(contactFromFacts(facts("messages-noreply@social.example", { received: 4 }), NOW), null);
  assert.equal(contactFromFacts(facts("receipts@pay.example", { received: 4 }), NOW), null);
  assert.ok(contactFromFacts(facts("noreen@example.com", { received: 1 }), NOW)); // not a no-reply
  assert.equal(contactFromFacts(facts("deals@shop.example", { unsubscribable: true, received: 4 }), NOW), null);
  assert.ok(contactFromFacts(facts("updates@club.example", { sentTo: 1 }), NOW));
  assert.ok(contactFromFacts(facts("sam@example.com", { received: 1 }), NOW));
  // A name that is only the address isn't shown as a name.
  assert.equal(contactFromFacts(facts("sam@example.com", { name: "sam@example.com", received: 1 }), NOW)?.name, "");
});

test("mergeContacts keeps one row per address with the best name and score", () => {
  const merged = mergeContacts(
    [{ name: "", email: "Jo@Example.com", score: 3 }],
    [{ name: "Jo Smith", email: "jo@example.com" }, { name: "x", email: "not-an-address" }],
  );
  assert.deepEqual(merged, [{ name: "Jo Smith", email: "jo@example.com", score: 3 }]);
});

test("matching is by the start of a word of the name or address", () => {
  const jo = { name: "Jordan Lee", email: "jlee@acme.example" };
  assert.equal(matchTier(jo, "jor"), 0);
  assert.equal(matchTier(jo, "jle"), 0);
  assert.equal(matchTier(jo, "lee"), 1);
  assert.equal(matchTier(jo, "acme"), 1);
  assert.equal(matchTier(jo, "jordan l"), 0);
  assert.equal(matchTier(jo, "lee jor"), 1);
  assert.equal(matchTier(jo, "@acme"), 1);
  assert.equal(matchTier(jo, "rdan"), -1); // the middle of a word doesn't match
  assert.equal(matchTier(jo, "lee smith"), -1);
  assert.equal(matchTier(jo, "  "), -1);
});

test("matchContacts puts starts-with first, then score, and skips current recipients", () => {
  const people = [
    { name: "Sam Carter", email: "sam@harbor.example", score: 1 },
    { name: "Alex Samson", email: "alex@samson.example", score: 9 },
    { name: "Samira Diaz", email: "samira@diaz.example", score: 5 },
    { name: "Nobody", email: "nobody@example.com", score: 20 },
  ];
  assert.deepEqual(
    matchContacts(people, "sam").map((p) => p.email),
    ["samira@diaz.example", "sam@harbor.example", "alex@samson.example"],
  );
  assert.deepEqual(
    matchContacts(people, "sam", new Set(["samira@diaz.example"])).map((p) => p.email),
    ["sam@harbor.example", "alex@samson.example"],
  );
  assert.deepEqual(matchContacts(people, "sam", new Set(), 1).map((p) => p.email), ["samira@diaz.example"]);
  assert.deepEqual(matchContacts(people, ""), []);
});

test("highlight marks the typed part where it starts a word", () => {
  const hits = (text: string, q: string) =>
    highlight(text, q)
      .filter((s) => s.hit)
      .map((s) => s.text);
  assert.deepEqual(hits("Jordan Lee", "jor"), ["Jor"]);
  assert.deepEqual(hits("Jordan Lee", "lee jo"), ["Jo", "Lee"]);
  assert.deepEqual(hits("jlee@acme.example", "acme"), ["acme"]);
  assert.deepEqual(hits("Jordan Lee", "rdan"), []);
  assert.equal(
    highlight("Jordan Lee", "jor")
      .map((s) => s.text)
      .join(""),
    "Jordan Lee",
  );
});
