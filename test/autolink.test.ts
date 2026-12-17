import { test } from "node:test";
import assert from "node:assert/strict";
import { hrefFor, linkHtml, pastedLink, urlBefore } from "../lib/autolink.ts";

const found = (text: string) => {
  const f = urlBefore(text);
  return f && { address: text.slice(f.start, f.end), href: f.href };
};

test("the address that ends the text before the cursor", () => {
  assert.deepEqual(found("Here it is https://morganreed.example/plan?a=1&b=2"), { address: "https://morganreed.example/plan?a=1&b=2", href: "https://morganreed.example/plan?a=1&b=2" });
  assert.deepEqual(found("http://cal.example"), { address: "http://cal.example", href: "http://cal.example" });
  assert.deepEqual(found("see www.morganreed.example/docs"), { address: "www.morganreed.example/docs", href: "https://www.morganreed.example/docs" });
  assert.deepEqual(found("dev at http://localhost:3400/setup"), { address: "http://localhost:3400/setup", href: "http://localhost:3400/setup" });
  assert.deepEqual(found("HTTPS://Example.COM"), { address: "HTTPS://Example.COM", href: "HTTPS://Example.COM" });
});

test("punctuation and brackets around it stay outside the link", () => {
  assert.deepEqual(found("Read https://example.com/a."), { address: "https://example.com/a", href: "https://example.com/a" });
  assert.deepEqual(found("(see https://example.com/a)"), { address: "https://example.com/a", href: "https://example.com/a" });
  assert.deepEqual(found('"https://example.com",'), { address: "https://example.com", href: "https://example.com" });
  assert.deepEqual(found("https://en.wikipedia.example/wiki/Foo_(bar)"), { address: "https://en.wikipedia.example/wiki/Foo_(bar)", href: "https://en.wikipedia.example/wiki/Foo_(bar)" });
  assert.deepEqual(found("<https://example.com/x>"), { address: "https://example.com/x", href: "https://example.com/x" });
  const f = urlBefore("Read https://example.com/a?!")!;
  assert.equal(f.end, "Read https://example.com/a".length);
});

test("words that only look a little like addresses stay text", () => {
  for (const t of ["", "hello", "hello ", "node.js", "e.g.", "example.com", "alex@example.com", "https://", "https://x", "www.example", "ftp://example.com", "mailto:alex@example.com", "javascript:alert(1)"]) {
    assert.equal(urlBefore(t), null, t);
  }
  // The cursor after a space: the address is no longer the last word.
  assert.equal(urlBefore("https://example.com "), null);
});

test("a paste that is one address becomes a link; anything else is pasted as it is", () => {
  assert.equal(pastedLink("https://example.com/x?y=1"), "https://example.com/x?y=1");
  assert.equal(pastedLink("  www.example.com\n"), "https://www.example.com");
  assert.equal(pastedLink("https://example.com and more"), null);
  assert.equal(pastedLink("example.com"), null);
  assert.equal(pastedLink(""), null);
  assert.equal(pastedLink("https://example.com/\"onmouseover=x"), null);
});

test("the link's HTML is escaped", () => {
  assert.equal(linkHtml(" https://example.com/?a=1&b=<2> ", "https://example.com/?a=1&b=<2>"), '<a href="https://example.com/?a=1&amp;b=&lt;2&gt;">https://example.com/?a=1&amp;b=&lt;2&gt;</a>');
  assert.equal(hrefFor("www.x.example"), "https://www.x.example");
});
