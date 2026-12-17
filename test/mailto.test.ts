import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_RECIPIENTS, bodyHtml, handlerUrl, mailtoFromParam, parseMailto } from "../lib/mailto.ts";

const emails = (list: { email: string }[]) => list.map((p) => p.email);

test("a plain address", () => {
  assert.deepEqual(parseMailto("mailto:jordan@morganreed.example"), {
    to: [{ name: "", email: "jordan@morganreed.example" }],
    cc: [],
    bcc: [],
    subject: "",
    body: "",
  });
  assert.deepEqual(emails(parseMailto("MAILTO:Jordan@MorganReed.example")!.to), ["Jordan@MorganReed.example"]);
});

test("several addresses, subject, body, cc and bcc (RFC 6068)", () => {
  const d = parseMailto("mailto:a@example.com,b@example.com?subject=Lunch%20on%20Friday%3F&body=Hi%20both%2C%0D%0A%0D%0AAre%20you%20free%3F&cc=c@example.com&bcc=d@example.com")!;
  assert.deepEqual(emails(d.to), ["a@example.com", "b@example.com"]);
  assert.deepEqual(emails(d.cc), ["c@example.com"]);
  assert.deepEqual(emails(d.bcc), ["d@example.com"]);
  assert.equal(d.subject, "Lunch on Friday?");
  assert.equal(d.body, "Hi both,\n\nAre you free?");
});

test("to= in the query, encoded addresses, names in angle brackets", () => {
  const d = parseMailto("mailto:?to=a%40example.com&to=Sam%20Lee%20%3Csam@example.com%3E")!;
  assert.deepEqual(d.to, [
    { name: "", email: "a@example.com" },
    { name: "Sam Lee", email: "sam@example.com" },
  ]);
  assert.deepEqual(parseMailto('mailto:"Ana Ruiz" <ana@example.com>')!.to, [{ name: "Ana Ruiz", email: "ana@example.com" }]);
});

test("a plus is part of the address, not a space", () => {
  const d = parseMailto("mailto:alex+news@example.com?subject=a+b")!;
  assert.deepEqual(emails(d.to), ["alex+news@example.com"]);
  assert.equal(d.subject, "a+b");
});

test("each address once, To first; bad addresses dropped", () => {
  const d = parseMailto("mailto:a@example.com,not-an-address,A@example.com?cc=a@example.com,b@example.com&bcc=b@example.com;c@example.com")!;
  assert.deepEqual(emails(d.to), ["a@example.com"]);
  assert.deepEqual(emails(d.cc), ["b@example.com"]);
  assert.deepEqual(emails(d.bcc), ["c@example.com"]);
});

test("malformed escapes don't throw", () => {
  const d = parseMailto("mailto:a@example.com?subject=100%25%20sure%zz&body=50%")!;
  assert.equal(d.subject, "100% sure%zz");
  assert.equal(d.body, "50%");
});

test("limits: recipients, subject on one line, long bodies cut", () => {
  const many = Array.from({ length: 80 }, (_, i) => `p${i}@example.com`).join(",");
  assert.equal(parseMailto(`mailto:${many}`)!.to.length, MAX_RECIPIENTS);
  assert.equal(parseMailto("mailto:a@example.com?subject=one%0Atwo")!.subject, "one two");
  assert.equal(parseMailto(`mailto:a@example.com?body=${"x".repeat(30_000)}`)!.body.length, 20_000);
  assert.equal(parseMailto(`mailto:a@example.com?body=${"x".repeat(70_000)}`), null);
});

test("only mailto: links; unknown fields ignored", () => {
  assert.equal(parseMailto("https://example.com"), null);
  assert.equal(parseMailto("javascript:alert(1)"), null);
  assert.equal(parseMailto(""), null);
  const d = parseMailto("mailto:a@example.com?attach=/etc/passwd&in-reply-to=%3Cx@y%3E")!;
  assert.deepEqual(d, { to: [{ name: "", email: "a@example.com" }], cc: [], bcc: [], subject: "", body: "" });
});

test("the body becomes escaped lines", () => {
  assert.equal(bodyHtml(""), "");
  assert.equal(bodyHtml("Hi <b>there</b> & co\n\nBye"), "<div>Hi &lt;b&gt;there&lt;/b&gt; &amp; co</div><div><br></div><div>Bye</div>");
});

test("the ?mailto= parameter, once or twice encoded", () => {
  const link = "mailto:a@example.com?subject=Hi";
  assert.equal(mailtoFromParam(new URLSearchParams(`mailto=${encodeURIComponent(link)}`).get("mailto")), link);
  assert.equal(mailtoFromParam(new URLSearchParams(`mailto=${encodeURIComponent(encodeURIComponent(link))}`).get("mailto")), link);
  assert.equal(mailtoFromParam("https://example.com"), null);
  assert.equal(mailtoFromParam(null), null);
});

test("the address a browser is given", () => {
  assert.equal(handlerUrl("https://mail.example.com/"), "https://mail.example.com/?mailto=%s");
});
