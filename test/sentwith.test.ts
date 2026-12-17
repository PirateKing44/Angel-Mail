import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSentWith, SITE_URL, sentWithBlock } from "../lib/sentwith.ts";
import { APP_NAME } from "../lib/brand.ts";
import { mimeFor, planSeparateSend, validOutgoing } from "../lib/compose.ts";
import { parseMime } from "../lib/mime.ts";

const me = { name: "Alex Morgan", email: "alex@example.com" };
const mail = (extra: object = {}) =>
  validOutgoing({
    to: [{ name: "Jordan", email: "jordan@example.org" }],
    subject: "Hello",
    html: '<div>See <a href="https://example.org/plan">the plan</a></div>',
    quoteHtml: '<div class="gmail_quote">earlier</div>',
    ...extra,
  });

test("the line names the app and links to its site", () => {
  const b = sentWithBlock();
  assert.equal(SITE_URL, "https://angelmail.io");
  assert.ok(b.includes(`Sent with <a href="${SITE_URL}"`));
  assert.ok(b.includes(`>${APP_NAME}</a>`));
  assert.equal(hasSentWith(b), true);
  assert.equal(hasSentWith("<div>Sent with love</div>"), false);
  // A configured name is escaped.
  const odd = sentWithBlock("A&B <Mail>", 'https://x.example/?a=1&b="2"');
  assert.ok(odd.includes('href="https://x.example/?a=1&amp;b=&quot;2&quot;"'));
  assert.ok(odd.includes(">A&amp;B &lt;Mail&gt;</a>"));
});

test("a request can't turn it on or off: only performSend sets it", () => {
  assert.equal(mail({ sentWith: false }).sentWith, undefined);
  assert.equal(mail({ sentWith: true }).sentWith, undefined);
});

test("a request keeps only an opaque Draft for me run id", () => {
  assert.equal(mail({ aiDraftRunId: "draft_run-1234" }).aiDraftRunId, "draft_run-1234");
  assert.equal(mail({ aiDraftRunId: "<script>" }).aiDraftRunId, undefined);
  assert.equal(mail({ aiDraftRunId: "short" }).aiDraftRunId, undefined);
});

test("it goes under the signature and above the quoted thread; plain text carries the link", () => {
  const m = { ...mail(), signatureHtml: "<div>Alex</div>", sentWith: true };
  const p = parseMime(mimeFor(me, m));
  const sig = p.html.indexOf("Alex</div>");
  const line = p.html.indexOf("Sent with");
  const quote = p.html.indexOf("gmail_quote");
  assert.ok(sig > 0 && line > sig && quote > line, "signature, then the line, then the quote");
  assert.ok(p.text.includes(`Sent with ${APP_NAME} (${SITE_URL})`));
  // Off: nothing added.
  assert.equal(parseMime(mimeFor(me, { ...m, sentWith: false })).html.includes("Sent with"), false);
  assert.equal(parseMime(mimeFor(me, mail())).html.includes("Sent with"), false);
});

test("tracked mail: every copy has the line, and its link is never made a click link", () => {
  const m = { ...mail(), sentWith: true };
  const plan = planSeparateSend(me, m, "https://mail.example.com", { id: (() => { let i = 0; return () => `id${++i}`; })() });
  assert.deepEqual(plan.links, ["https://example.org/plan"], "only the owner's own links are tracked");
  for (const raw of [plan.clean, ...plan.copies.map((c) => c.mime)]) {
    const html = parseMime(raw).html;
    assert.ok(html.includes(`Sent with <a href="${SITE_URL}"`));
  }
  const copy = parseMime(plan.copies[0].mime).html;
  assert.ok(copy.includes("https://mail.example.com/c/"), "the owner's link is tracked in the recipient's copy");
});
