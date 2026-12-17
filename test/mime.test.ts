import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMime, parsePeople, fillVariables, htmlToText, fromBase64Url, toBase64Url } from "../lib/mime.ts";

test("parses address lists with quoted commas", () => {
  assert.deepEqual(parsePeople('"Lee, Jordan" <Jordan@Example.com>, sam@x.io, Priya Shah <priya@n.co>'), [
    { name: "Lee, Jordan", email: "jordan@example.com" },
    { name: "", email: "sam@x.io" },
    { name: "Priya Shah", email: "priya@n.co" },
  ]);
});

test("fills snippet variables from the first recipient and keeps unknown ones", () => {
  const out = fillVariables("Hi {first_name} ({email}), {action_item_1}", { name: "Jordan Lee", email: "j@x.com" });
  assert.equal(out, "Hi Jordan (j@x.com), {action_item_1}");
  assert.equal(fillVariables("Hi {first_name}", { name: "", email: "dana@x.com" }), "Hi dana");
});

test("builds a threaded multipart message", () => {
  const raw = buildMime({
    from: { name: "Alex Morgan", email: "a@x.com" },
    to: [{ name: "Jordan", email: "j@x.com" }],
    cc: [],
    bcc: [],
    subject: "Re: Plan ✓",
    html: "<p>Sounds good</p>",
    inReplyTo: "<m1@x>",
    references: "<m0@x>",
    boundary: "sm_test",
    messageId: "<abc@mail.example.com>",
    date: new Date("2026-10-14T20:00:00Z"),
  });
  assert.match(raw, /^From: Alex Morgan <a@x\.com>\r\nTo: Jordan <j@x\.com>\r\n/);
  assert.match(raw, /Subject: =\?UTF-8\?B\?/);
  assert.match(raw, /In-Reply-To: <m1@x>\r\nReferences: <m0@x> <m1@x>/);
  assert.match(raw, /multipart\/alternative; boundary="sm_test"/);
  assert.match(raw, /\r\nDate: Wed, 14 Oct 2026 20:00:00 \+0000\r\nMessage-ID: <abc@mail\.example\.com>\r\n/);
  assert.equal(fromBase64Url(toBase64Url(raw)), raw);
  assert.equal(htmlToText('<p>Hi</p><p>See <a href="https://x.com">site</a></p>'), "Hi\nSee site (https://x.com)");
});
