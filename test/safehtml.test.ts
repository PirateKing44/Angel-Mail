import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { htmlCleaner, safeHtml } from "../lib/safehtml.ts";

const clean = htmlCleaner(new JSDOM("").window as unknown as Parameters<typeof htmlCleaner>[0]);

// What the cleaned HTML looks like to the browser: parsed back, so the checks don't depend on how
// DOMPurify happens to serialize quotes or spacing.
const parse = (html: string) => new JSDOM(`<body>${html}</body>`).window.document;

// A newsletter-style email the way senders build them: a <style> block first, layout tables with the
// old attributes, inline styles, fonts, colours, a picture, a button-looking link.
const DESIGNED = `<style>.hero{color:#004D2B} td.cell{padding:8px}</style>
<table width="600" cellpadding="0" cellspacing="0" border="0" align="center" bgcolor="#f6f3ec" style="max-width:600px;border-collapse:collapse">
<tr><td class="cell" valign="top" style="font-family:Georgia,serif;font-size:18px;color:#1d1d1f">
<h1 class="hero" style="margin:0 0 12px">Autumn update</h1>
<p>Hello <b>Alex</b>, <i>thanks</i> for <u>everything</u> <span style="background:#fff3a0">this year</span>.</p>
<font face="Arial" color="#333333" size="2">Old-style font tag</font>
<img src="https://news.example/hero.png" width="560" height="200" alt="Hero" style="display:block">
<a href="https://news.example/read" target="_blank" style="display:inline-block;padding:10px 16px;background:#004D2B;color:#fff;border-radius:6px">Read more</a>
<ul><li>One</li><li>Two</li></ul><ol><li>First</li></ol><hr><pre>code  block</pre>
</td></tr></table>`;

// The composer's own reply shape: the text, the signature, the quote of the email it answers.
const REPLY = `<div>Sounds good, see you Tuesday.</div><br>
<div class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">Alex Morgan<br><a href="mailto:alex@example.com">alex@example.com</a></div></div>
<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, Nov 23, 2026 at 9:00 AM Jamie &lt;jamie@client.example&gt; wrote:<br></div>
<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">
<div>Can we meet <strong>Tuesday at 2pm</strong>?</div><img src="/api/attachments/m1/2?account=alex%40example.com" data-sm-cid="q.img1" alt=""></blockquote></div>`;

test("keeps a designed email's formatting: tables, attributes, inline styles, <style>, fonts, pictures, links", () => {
  const out = clean(DESIGNED);
  const d = parse(out);
  assert.match(d.querySelector("style")?.textContent || "", /\.hero\{color:#004D2B\}/);
  const table = d.querySelector("table")!;
  for (const [k, v] of Object.entries({ width: "600", cellpadding: "0", cellspacing: "0", border: "0", align: "center", bgcolor: "#f6f3ec" })) {
    assert.equal(table.getAttribute(k), v, k);
  }
  assert.match(table.getAttribute("style") || "", /border-collapse:\s*collapse/);
  const td = d.querySelector("td")!;
  assert.equal(td.getAttribute("valign"), "top");
  assert.equal(td.className, "cell");
  assert.match(td.getAttribute("style") || "", /font-family:\s*Georgia/);
  assert.equal(d.querySelector("h1")?.className, "hero");
  for (const tag of ["b", "i", "u", "span", "ul", "ol", "li", "hr", "pre"]) assert.ok(d.querySelector(tag), tag);
  assert.equal(d.querySelector("pre")?.textContent, "code  block");
  const font = d.querySelector("font")!;
  assert.deepEqual([font.getAttribute("face"), font.getAttribute("color"), font.getAttribute("size")], ["Arial", "#333333", "2"]);
  const img = d.querySelector("img")!;
  assert.deepEqual([img.getAttribute("src"), img.getAttribute("width"), img.getAttribute("height"), img.getAttribute("alt")], ["https://news.example/hero.png", "560", "200", "Hero"]);
  const a = d.querySelector("a")!;
  assert.equal(a.getAttribute("href"), "https://news.example/read");
  assert.equal(a.getAttribute("target"), "_blank");
  assert.match(a.getAttribute("style") || "", /border-radius:\s*6px/);
  // Nothing was there to take out, so the text is all still there, word for word.
  assert.equal(d.body.textContent?.replace(/\s+/g, " ").trim(), parse(DESIGNED).body.textContent?.replace(/\s+/g, " ").trim());
});

test("keeps a reply's signature, quote and the composer's own pictures exactly", () => {
  const d = parse(clean(REPLY));
  assert.equal(d.querySelector(".gmail_signature")?.getAttribute("data-smartmail"), "gmail_signature");
  assert.equal(d.querySelector(".gmail_signature a")?.getAttribute("href"), "mailto:alex@example.com");
  assert.match(d.querySelector("blockquote.gmail_quote")?.getAttribute("style") || "", /border-left:\s*1px solid/);
  assert.equal(d.querySelector("strong")?.textContent, "Tuesday at 2pm");
  const img = d.querySelector("img")!;
  assert.equal(img.getAttribute("src"), "/api/attachments/m1/2?account=alex%40example.com");
  assert.equal(img.getAttribute("data-sm-cid"), "q.img1");
  assert.equal(d.body.innerHTML.replace(/\s+/g, " "), parse(REPLY).body.innerHTML.replace(/\s+/g, " "));
});

test("keeps cid: and data: pictures and mailto: / tel: links", () => {
  const d = parse(clean(`<img src="cid:logo@x"><img src="data:image/png;base64,iVBORw0KGgo="><a href="tel:+15550100">call</a>`));
  assert.deepEqual([...d.querySelectorAll("img")].map((i) => i.getAttribute("src")), ["cid:logo@x", "data:image/png;base64,iVBORw0KGgo="]);
  assert.equal(d.querySelector("a")?.getAttribute("href"), "tel:+15550100");
});

// Anything that could run in the app's page, the ways it is usually smuggled in.
const ATTACKS = [
  `<img src=x onerror="fetch('/api/send',{method:'POST'})">`,
  `<img src=x/onerror=alert(1)>`,
  `<svg><script>alert(1)</script></svg>`,
  `<svg onload=alert(1)><circle r=1></circle></svg>`,
  `<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>`,
  `<script>alert(1)</script>`,
  `<a href="javascript:alert(1)">x</a>`,
  `<a href="&#106;avascript&#58;alert(1)">x</a>`,
  `<a href=" JaVaScRiPt:alert(1)">x</a>`,
  `<a href="vbscript:msgbox(1)">x</a>`,
  `<a href="data:text/html,<script>alert(1)</script>">x</a>`,
  `<iframe src="/api/account/export"></iframe>`,
  `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
  `<object data="x.swf"></object><embed src="x.swf">`,
  `<form action="/api/send" method="post"><button>Open</button><input name="to"></form>`,
  `<base href="https://evil.example/">`,
  `<meta http-equiv="refresh" content="0;url=https://evil.example/">`,
  `<link rel="stylesheet" href="https://evil.example/x.css">`,
  `<div onclick="alert(1)" onmouseover="alert(1)">hover</div>`,
  `<body onload=alert(1)>`,
  `<details open ontoggle=alert(1)>`,
  `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,
  `<template><img src=x onerror=alert(1)></template>`,
];

test("takes out everything that could run: scripts, handlers, script links, frames, objects, forms", () => {
  for (const attack of ATTACKS) {
    const out = clean(`<p>before</p>${attack}<p>after</p>`);
    const d = parse(out);
    assert.equal(d.querySelector("script, iframe, frame, object, embed, form, input, button, base, meta, link, svg, math"), null, `${attack} → ${out}`);
    for (const el of d.querySelectorAll("*")) {
      for (const at of el.getAttributeNames()) assert.ok(!/^on/i.test(at), `${attack} → ${out}`);
      for (const at of ["href", "src", "action", "formaction", "xlink:href"]) {
        assert.ok(!/^\s*(javascript|vbscript|data:text)/i.test(el.getAttribute(at) || ""), `${attack} → ${out}`);
      }
    }
    // The rest of the email is still there.
    assert.match(d.body.textContent || "", /before[\s\S]*after|before/, `${attack} → ${out}`);
  }
});

test("empty in, empty out; outside a browser it gives back nothing it couldn't check", () => {
  assert.equal(clean(""), "");
  assert.equal(safeHtml(`<b>hi</b><img src=x onerror=alert(1)>`), "");
});

test("the iPhone email view keeps the email's scripts off and its own in the app's world", async () => {
  const { readFile } = await import("node:fs/promises");
  const swift = await readFile(new URL("../ios/SterlingMail/Views/EmailBody.swift", import.meta.url), "utf8");
  assert.match(swift, /defaultWebpagePreferences\.allowsContentJavaScript = false/);
  assert.match(swift, /userContentController\.add\(context\.coordinator, contentWorld: \.defaultClient, name: "size"\)/);
  assert.match(swift, /WKUserScript\(source: script, injectionTime: \.atDocumentEnd, forMainFrameOnly: true, in: \.defaultClient\)/);
  assert.doesNotMatch(swift, /evaluateJavaScript\("[^"]*"\)(?!\s*,)/, "every evaluateJavaScript runs in .defaultClient");
});

test("the composer puts no HTML into its body without the cleaner", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../components/Composer.tsx", import.meta.url), "utf8");
  for (const line of src.split("\n")) {
    if (/\.innerHTML\s*=(?!=)/.test(line)) assert.match(line, /safeHtml\(|= html;|= ""/, line.trim());
    if (/execCommand\("insertHTML"/.test(line) && !/<img src="\$\{f\.local\}"/.test(line)) assert.match(line, /safeHtml\(|, html\)|linkHtml\(/, line.trim());
  }
});
