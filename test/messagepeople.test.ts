import { test } from "node:test";
import assert from "node:assert/strict";
import { addressGroups, publicRecipients } from "../lib/messagepeople.ts";

const from = { name: "Jordan Lee", email: "jordan@example.com" };
const me = { name: "Alex Morgan", email: "alex@example.com" };
const teammate = { name: "Chen, Avery", email: "avery@northwind.example" };
const blind = { name: "", email: "private@example.com" };
const reply = { name: "Support", email: "support@example.com" };

test("message details show only the address fields present on that message", () => {
  assert.deepEqual(addressGroups({ from, to: [me], cc: [] }), [["From", [from]], ["To", [me]]]);
  assert.deepEqual(addressGroups({ from, to: [], cc: [teammate], replyTo: [reply], bcc: [blind] }), [
    ["From", [from]], ["Reply-To", [reply]], ["Cc", [teammate]], ["Bcc", [blind]],
  ]);
});

test("copy To and Cc preserves order, excludes blind and reply addresses, and copies each address once", () => {
  const message = { from, to: [me], cc: [teammate, { ...me, email: "Alex@example.com" }], bcc: [blind], replyTo: [reply] };
  assert.deepEqual(publicRecipients(message), [me.email, teammate.email]);
  assert.deepEqual(publicRecipients({ ...message, to: [], cc: [] }), []);
});
