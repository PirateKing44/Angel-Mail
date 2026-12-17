import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSignature, extractSignature, hasSignature, signatureBlock } from "../lib/signature.ts";
import { mimeFor } from "../lib/compose.ts";

// Shaped like a reply another mail app sent from Alex's inbox: text, tracker, signature, quote.
const TRACKED_REPLY = `<div><div>Ok</div><div style="display:none"><img src="https://r.example/x.gif"/></div><br/>
<div class="gmail_signature"><div><div dir="ltr"><div>Alex Morgan</div><div><a href="https://morganreed.example/">MorganReed.example</a></div></div></div></div>
</div><div class="gmail_extra"><div class="gmail_quote">On Wed wrote:<blockquote class="gmail_quote"><div class="gmail_signature">Their sig</div></blockquote></div></div>`;

test("finds the sender's signature, nested divs and all", () => {
  const sig = extractSignature(TRACKED_REPLY);
  assert.match(sig, /^<div><div dir="ltr"><div>Alex Morgan<\/div>/);
  assert.match(sig, /MorganReed\.example<\/a><\/div><\/div><\/div>$/);
  assert.doesNotMatch(sig, /Their sig/);
});

test("ignores a signature that only appears inside the quoted thread", () => {
  assert.equal(extractSignature(`<p>Thanks</p><div class="gmail_quote"><div class="gmail_signature">Someone else</div></div>`), "");
  assert.equal(extractSignature("<p>No signature</p>"), "");
});

test("hasSignature spots a body that already carries one", () => {
  assert.ok(hasSignature(`<p>Hi</p><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">A</div>`));
  assert.ok(!hasSignature("<p>Hi</p>"));
});

test("the signature goes after the tracker and before the quote", () => {
  const raw = mimeFor(
    { name: "Alex", email: "alex@example.com" },
    { to: [{ name: "", email: "r@example.com" }], cc: [], bcc: [], subject: "Re: x", html: "<p>New text</p>", quoteHtml: '<div class="gmail_quote">old</div>', snippetIds: [], track: true, signatureHtml: "<div>Alex Morgan</div>" },
    { pixel: '<img src="https://t.example/t/abc.gif">' },
  );
  const html = Buffer.from(raw.split("Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n")[1].split("\r\n--")[0].replace(/\s+/g, ""), "base64").toString("utf8");
  const at = (s: string) => html.indexOf(s);
  assert.ok(at("New text") < at("t/abc.gif") && at("t/abc.gif") < at("Alex Morgan") && at("Alex Morgan") < at("gmail_quote"));
  assert.equal(signatureBlock("  "), "");
});

test("cleanSignature keeps formatting and links, drops anything that runs", () => {
  const dirty = `<div style="color:#414141">Alex <b>Morgan</b></div><a href="https://morganreed.example/" target="_blank">Site</a><script>alert(1)</script><img src="https://x.example/logo.png" onerror="alert(2)"><a href="javascript:alert(3)">x</a><iframe src="https://evil.example"></iframe><img src="data:image/png;base64,AAAA">`;
  const clean = cleanSignature(dirty);
  assert.match(clean, /<div style="color:#414141">Alex <b>Morgan<\/b><\/div>/);
  assert.match(clean, /href="https:\/\/morganreed\.example\/"/);
  assert.match(clean, /src="https:\/\/x\.example\/logo\.png"/);
  assert.match(clean, /data:image\/png/);
  assert.doesNotMatch(clean, /script|onerror|javascript:|iframe/i);
});
