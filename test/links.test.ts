import { test } from "node:test";
import assert from "node:assert/strict";
import { extractLinks, linkify, rewriteLinks } from "../lib/tracking.ts";
import { planSeparateSend } from "../lib/compose.ts";

const BASE = "https://mail.example.com";

test("only http(s) links are tracked, in order, with entities decoded", () => {
  const html =
    '<p>See <a href="https://morganreed.example/plan?a=1&amp;b=2">the plan</a>, ' +
    '<a href="mailto:a@b.com">email</a>, <a href="tel:+12025550000">call</a>, <a href="#top">top</a>, ' +
    "<a class='x' href='http://cal.example/alex'>book</a>, <a href=\"https://morganreed.example\">https://morganreed.example</a>, " +
    '<a href="https://morganreed.example">www.morganreed.example</a>, <a href="https://x.com/y">x.com/y</a>, and our own ' +
    '<a href="https://mail.example.com/t/abcdefgh12.gif">pixel</a>.</p>';
  assert.deepEqual(extractLinks(html, BASE), ["https://morganreed.example/plan?a=1&b=2", "http://cal.example/alex"]);
  const out = rewriteLinks(html, BASE, "TRACKED123");
  assert.ok(out.includes('href="https://mail.example.com/c/TRACKED123/0"'));
  assert.ok(out.includes("href='https://mail.example.com/c/TRACKED123/1'"));
  assert.ok(out.includes('href="mailto:a@b.com"') && out.includes('href="tel:+12025550000"') && out.includes('href="#top"'));
  // Links whose visible text is a web address are never rewritten (spam filters flag the mismatch).
  assert.ok(out.includes('<a href="https://morganreed.example">https://morganreed.example</a>'));
  assert.ok(out.includes('<a href="https://morganreed.example">www.morganreed.example</a>'));
  assert.ok(out.includes('<a href="https://x.com/y">x.com/y</a>'));
  assert.ok(out.includes(">the plan</a>"), "link text is unchanged");
});

test("each recipient gets their own click links; quote and Sent copy keep the real links", () => {
  let n = 0;
  const plan = planSeparateSend(
    { name: "Alex", email: "alex.morgan@example.net" },
    {
      to: [{ name: "Dana", email: "dana@example.com" }],
      cc: [{ name: "Sam", email: "sam@example.com" }],
      bcc: [],
      subject: "Plan",
      html: '<p>Here: <a href="https://morganreed.example/plan">plan</a></p>',
      quoteHtml: '<div class="gmail_quote"><a href="https://old.example.com/x">old link</a></div>',
      snippetIds: [],
      track: true,
    },
    BASE,
    { id: () => `id${++n}xxxxxxxx` },
  );
  assert.deepEqual(plan.links, ["https://morganreed.example/plan"]);
  const html = (raw: string) =>
    Buffer.from(raw.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split("\r\n--")[0].replace(/\s+/g, ""), "base64").toString("utf8");
  const [dana, sam] = plan.copies;
  assert.ok(html(dana.mime).includes(`${BASE}/c/${dana.trackedId}/0`));
  assert.ok(html(sam.mime).includes(`${BASE}/c/${sam.trackedId}/0`));
  assert.notEqual(dana.trackedId, sam.trackedId);
  for (const c of plan.copies) assert.ok(html(c.mime).includes('href="https://old.example.com/x"'), "quoted links untouched");
  assert.ok(html(plan.clean).includes('href="https://morganreed.example/plan"'));
  assert.doesNotMatch(html(plan.clean), /\/c\//);
});

test("typed web addresses become links; existing links and attributes are untouched", () => {
  assert.equal(
    linkify("See https://morganreed.example/plan. Or www.cal.example/alex, thanks"),
    'See <a href="https://morganreed.example/plan">https://morganreed.example/plan</a>. Or <a href="https://www.cal.example/alex">www.cal.example/alex</a>, thanks',
  );
  const html = '<a href="https://x.com/a">https://x.com/a</a> <img src="https://x.com/i.png">';
  assert.equal(linkify(html), html);
  assert.equal(linkify("<div>Plan: https://morganreed.example</div>"), '<div>Plan: <a href="https://morganreed.example">https://morganreed.example</a></div>');
});
