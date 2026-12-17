import { test } from "node:test";
import assert from "node:assert/strict";
import { planSeparateSend } from "../lib/compose.ts";

const b64 = (raw: string) =>
  Buffer.from(raw.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split("\r\n--")[0].replace(/\s+/g, ""), "base64").toString("utf8");

test("one tracked copy per recipient, clean copy for Sent, Bcc never shown", () => {
  let n = 0;
  const plan = planSeparateSend(
    { name: "Alex Morgan", email: "alex.morgan@example.net" },
    {
      to: [{ name: "Riley Chen", email: "rchen@example.com" }],
      cc: [{ name: "Casey", email: "cwong@example.com" }, { name: "", email: "alex.morgan@example.net" }],
      bcc: [{ name: "Jordan", email: "jordan@example.com" }, { name: "Riley Chen", email: "rchen@example.com" }],
      subject: "Re: Follow up",
      html: "<p>Wednesday works.</p>",
      quoteHtml: '<div class="gmail_quote">On Tue, Riley wrote:</div>',
      snippetIds: [],
      track: true,
    },
    "https://mail.example.com",
    { id: () => `id${++n}xxxxxxxx`, date: new Date("2026-10-14T20:00:00Z") },
  );

  assert.equal(plan.messageId, "<id1xxxxxxxx@mail.example.com>");
  // Duplicates collapse: Riley once, plus Casey, Alex and Jordan.
  assert.deepEqual(plan.copies.map((c) => c.rcpt), ["rchen@example.com", "cwong@example.com", "alex.morgan@example.net", "jordan@example.com"]);
  assert.deepEqual(plan.copies.map((c) => !!c.trackedId), [true, true, false, true]);

  const trackers = new Set<string>();
  for (const c of plan.copies) {
    assert.match(c.mime, /\r\nMessage-ID: <id1xxxxxxxx@mail\.example\.com>\r\n/);
    assert.match(c.mime, /\r\nTo: Riley Chen <rchen@example\.com>\r\nCc: Casey <cwong@example\.com>, alex\.morgan@example\.net\r\n/);
    assert.doesNotMatch(c.mime, /\r\nBcc:/);
    const html = b64(c.mime);
    if (c.trackedId) {
      const url = `https://mail.example.com/t/${c.trackedId}.gif`;
      assert.ok(html.includes(url), "copy carries its own tracker");
      trackers.add(url);
      // Tracker sits after the new text and before the quoted thread.
      assert.ok(html.indexOf("Wednesday works") < html.indexOf(url) && html.indexOf(url) < html.indexOf("gmail_quote"));
    } else assert.doesNotMatch(html, /\/t\/[^"]+\.gif/);
  }
  assert.equal(trackers.size, 3);

  // The Sent copy: no tracker, and it keeps the Bcc line for your records.
  assert.doesNotMatch(b64(plan.clean), /\/t\/[^"]+\.gif/);
  assert.match(plan.clean, /\r\nBcc: Jordan <jordan@example\.com>, Riley Chen <rchen@example\.com>\r\n/);
});
