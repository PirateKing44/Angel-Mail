import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentHeaders, attachmentUrl, canPreview, contentDisposition, effectiveMime, fileKind, formatSize, pickAccount, safeFilename } from "../lib/attachments.ts";

test("file names keep their real spelling through RFC 5987", () => {
  assert.equal(contentDisposition("4% addendum.pdf", true), `attachment; filename="4_ addendum.pdf"; filename*=UTF-8''4%25%20addendum.pdf`);
  assert.equal(contentDisposition("Résumé – Sam.docx", false), `inline; filename="R_sum_ _ Sam.docx"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%E2%80%93%20Sam.docx`);
  // RFC 5987 attr-char excludes ' ( ) *, which encodeURIComponent leaves alone.
  assert.match(contentDisposition("Bob's (final)*.pdf", true), /filename\*=UTF-8''Bob%27s%20%28final%29%2A\.pdf$/);
});

test("names cannot break the header or carry a path", () => {
  assert.equal(safeFilename('../../etc/passwd'), "passwd");
  assert.equal(safeFilename('C:\\Users\\x\\a.pdf'), "a.pdf");
  assert.equal(safeFilename('evil"\r\nSet-Cookie: x.pdf'), "evilSet-Cookie: x.pdf");
  assert.equal(safeFilename(""), "attachment");
  assert.equal(safeFilename(".."), "attachment");
  assert.doesNotMatch(contentDisposition('a"\r\nb.pdf', true), /[\r\n]/);
});

test("only PDFs, pictures and plain text open in place", () => {
  assert.ok(canPreview("application/pdf"));
  assert.ok(canPreview("IMAGE/PNG; name=x.png"));
  assert.ok(!canPreview("text/html"));
  assert.ok(!canPreview("image/svg+xml"));
  assert.ok(!canPreview("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
});

test("octet-stream PDFs are recognised by extension, never upgraded to HTML", () => {
  assert.equal(effectiveMime("application/octet-stream", "contract.PDF"), "application/pdf");
  assert.equal(effectiveMime("application/octet-stream", "page.html"), "application/octet-stream");
  assert.equal(effectiveMime("", "photo.jpeg"), "image/jpeg");
});

test("headers: preview inline, ?download=1 saves, HTML and SVG always save as bytes", () => {
  const pdf = attachmentHeaders("a.pdf", "application/pdf", 10, false);
  assert.equal(pdf["content-type"], "application/pdf");
  assert.match(pdf["content-disposition"], /^inline;/);
  assert.equal(pdf["x-content-type-options"], "nosniff");
  assert.match(attachmentHeaders("a.pdf", "application/pdf", 10, true)["content-disposition"], /^attachment;/);
  const html = attachmentHeaders("x.html", "text/html", 10, false);
  assert.equal(html["content-type"], "application/octet-stream");
  assert.match(html["content-disposition"], /^attachment;/);
  assert.match(html["content-security-policy"], /sandbox/);
  const svg = attachmentHeaders("x.svg", "image/svg+xml", 10, false);
  assert.equal(svg["content-type"], "application/octet-stream");
  assert.match(svg["content-disposition"], /^attachment;/);
  assert.equal(attachmentHeaders("a.png", "image/png", 5, false)["content-length"], "5");
  // Office files keep their own type (their names contain "xml") so the phone and Mac open them right.
  const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  assert.equal(attachmentHeaders("a.docx", docx, 5, false)["content-type"], docx);
  assert.match(attachmentHeaders("a.docx", docx, 5, false)["content-disposition"], /^attachment;/);
});

test("the route only reads the owner's inbox or one linked to them", () => {
  const linked = new Set(["linked@example.org"]);
  const isLinked = (a: string) => linked.has(a);
  const owner = "owner@example.com";
  assert.equal(pickAccount(owner, null, isLinked), owner);
  assert.equal(pickAccount(owner, "", isLinked), owner);
  assert.equal(pickAccount(owner, " Owner@Example.com ", isLinked), owner);
  assert.equal(pickAccount(owner, "Linked@Example.org", isLinked), "linked@example.org");
  assert.equal(pickAccount(owner, "someone@else.com", isLinked), null);
});

test("download links carry the inbox and encode the ids", () => {
  assert.equal(attachmentUrl("linked@example.org", "19a2b", "1.2"), "/api/attachments/19a2b/1.2?account=linked%40example.org");
  assert.equal(attachmentUrl("", "t2-m0", "1", true), "/api/attachments/t2-m0/1?download=1");
});

test("sizes and icons", () => {
  assert.equal(formatSize(0), "");
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(38_000), "37 KB");
  assert.equal(formatSize(1_300_000), "1.2 MB");
  assert.equal(fileKind("4% addendum.pdf", "application/pdf"), "pdf");
  assert.equal(fileKind("a.xlsx", "application/octet-stream"), "sheet");
  assert.equal(fileKind("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "doc");
  assert.equal(fileKind("a.heic", "image/heic"), "image");
});
