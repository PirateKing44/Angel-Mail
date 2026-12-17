import { test } from "node:test";
import assert from "node:assert/strict";
import { draftBodyHtml } from "../lib/draft-html.ts";
import { buildMime, parseMime } from "../lib/mime.ts";

const reply = '<p>I updated the proposal. Any edits? I can send DocuSign.</p><p>Please send the legal company name and billing address.</p>';
const quote = '<div class="gmail_quote">On Tuesday:<blockquote><!doctype html><html><head><style>body { color: red }</style></head><body><p>Really enjoyed lunch.</p></body></html></blockquote></div>';
const expected = reply + '<div class="gmail_quote">On Tuesday:<blockquote><p>Really enjoyed lunch.</p></blockquote></div><p>After the quote.</p>';

test("opening a draft preserves the new reply before a full-document quote and content after it", () => {
  const html = `<!doctype html><html><body>${reply}${quote}<p>After the quote.</p></body></html>`;
  assert.equal(draftBodyHtml(html), expected);
});

test("an HTML fragment containing a quoted document keeps the reply too", () => {
  assert.equal(draftBodyHtml(reply + quote + '<p>After the quote.</p>'), expected);
});

test("save and reopen repeatedly through MIME preserves reply, quotes, links, and inline images", () => {
  let html = reply + '<p><a href="https://example.com/proposal">Proposal</a><img src="cid:diagram"></p>' + quote;
  const wanted = draftBodyHtml(html);
  for (let i = 0; i < 3; i++) {
    const raw = buildMime({ from: { name: "Alex", email: "alex@example.com" }, to: [{ name: "Ken", email: "ken@example.com" }], cc: [], bcc: [], subject: "Re: Proposal", html });
    html = draftBodyHtml(parseMime(raw).html);
    assert.equal(html, wanted);
  }
});

test("nested quotes and uppercase document tags do not discard any message", () => {
  const html = `<HTML><BODY>${reply}<blockquote><HTML><BODY>First quote<blockquote><html><body>Older quote</body></html></blockquote>Quote tail</BODY></HTML></blockquote>Reply tail</BODY></HTML>`;
  assert.equal(draftBodyHtml(html), `${reply}<blockquote>First quote<blockquote>Older quote</blockquote>Quote tail</blockquote>Reply tail`);
});

test("plain-text drafts are escaped and ordinary HTML fragments stay unchanged", () => {
  assert.equal(draftBodyHtml("", "Hi <Ken> & team\nNew reply"), "Hi &lt;Ken&gt; &amp; team<br>New reply");
  assert.equal(draftBodyHtml("<p>Hello</p>"), "<p>Hello</p>");
});
