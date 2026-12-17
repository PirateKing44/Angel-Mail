import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMime, encodeWords, decodeWords, fileParams, parseMime, type MimeFile } from "../lib/mime.ts";
import { MAX_ATTACH_BYTES, cidImages, cidToComposer, cleanFiles, inlineIds, overLimit, quotedImages } from "../lib/attachments.ts";
import { mimeFor, planSeparateSend, validOutgoing } from "../lib/compose.ts";
import type { OutgoingMail } from "../lib/types.ts";

const me = { name: "Alex Morgan", email: "alex.morgan@example.net" };
const bytes = (s: string) => new TextEncoder().encode(s);
const pdf: MimeFile = { filename: "Proposal.pdf", mimeType: "application/pdf", data: bytes("%PDF-1.4 fake proposal") };
const photo: MimeFile = { filename: "whiteboard.png", mimeType: "image/png", data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]), cid: "f1abc" };

const base = { from: me, to: [{ name: "Jordan", email: "j@x.com" }], cc: [], bcc: [], subject: "Files", boundary: "sm_t", date: new Date("2026-10-23T12:00:00Z") };

test("no files: plain multipart/alternative as before", () => {
  const raw = buildMime({ ...base, html: "<p>Hi</p>" });
  assert.match(raw, /\r\nContent-Type: multipart\/alternative; boundary="sm_t"\r\n\r\n--sm_t\r\n/);
  assert.doesNotMatch(raw, /multipart\/mixed|multipart\/related/);
});

test("attachments: multipart/mixed around the text, base64 parts with names", () => {
  const raw = buildMime({ ...base, html: "<p>See attached</p>", files: [pdf] });
  assert.match(raw, /\r\nContent-Type: multipart\/mixed; boundary="sm_t_m"\r\n\r\n--sm_t_m\r\nContent-Type: multipart\/alternative; boundary="sm_t"\r\n/);
  assert.match(raw, /Content-Type: application\/pdf; name="Proposal\.pdf"\r\nContent-Disposition: attachment; filename="Proposal\.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n/);
  assert.ok(raw.endsWith("--sm_t_m--\r\n"));
  const p = parseMime(raw);
  assert.equal(p.html.includes("See attached"), true);
  assert.equal(p.files.length, 1);
  assert.equal(p.files[0].filename, "Proposal.pdf");
  assert.equal(p.files[0].mimeType, "application/pdf");
  assert.deepEqual(Buffer.from(p.files[0].data), Buffer.from(pdf.data));
  for (const line of raw.split("\r\n")) assert.ok(line.length <= 998, "no line over 998 characters");
});

test("pictures in the text: multipart/related with Content-ID, inside mixed when there are also attachments", () => {
  const raw = buildMime({ ...base, html: '<p>Look:</p><img src="cid:f1abc">', files: [photo, pdf] });
  // mixed > related > alternative, as Gmail sends it.
  assert.match(raw, /Content-Type: multipart\/mixed; boundary="sm_t_m"\r\n\r\n--sm_t_m\r\nContent-Type: multipart\/related; boundary="sm_t_r"\r\n\r\n--sm_t_r\r\nContent-Type: multipart\/alternative; boundary="sm_t"/);
  assert.match(raw, /Content-Disposition: inline; filename="whiteboard\.png"\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <f1abc>\r\n/);
  const p = parseMime(raw);
  assert.deepEqual(
    p.files.map((f) => [f.filename, f.cid, f.inline]),
    [
      ["whiteboard.png", "f1abc", true],
      ["Proposal.pdf", undefined, false],
    ],
  );
  // Only a picture, no attachment: related at the top.
  assert.match(buildMime({ ...base, html: '<img src="cid:f1abc">', files: [photo] }), /\r\nContent-Type: multipart\/related; boundary="sm_t_r"\r\n/);
});

test("file names: RFC 2047 words in name/filename, RFC 2231 filename*, continued when long", () => {
  const p = fileParams("Résumé – Sam Rivera.docx");
  assert.match(p.name, /^name="=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?="$/);
  assert.match(p.disposition, /filename\*=UTF-8''R%C3%A9sum%C3%A9%20%E2%80%93%20Sam%20Rivera\.docx/);
  assert.equal(decodeWords(p.name.slice(6, -1)), "Résumé – Sam Rivera.docx");

  // Quotes and backslashes are escaped; slashes can't make a path.
  assert.equal(fileParams('my "best" file.pdf').name, 'name="my \\"best\\" file.pdf"');
  assert.equal(fileParams("../../etc/passwd").name, 'name=".._.._etc_passwd"');
  assert.equal(fileParams("").name, 'name="attachment"');

  const long = "Résumé ".repeat(20) + "final.pdf";
  const lp = fileParams(long);
  assert.match(lp.disposition, /filename\*0\*=UTF-8''/);
  assert.match(lp.disposition, /filename\*1\*=/);
  for (const line of lp.disposition.split("\r\n")) assert.ok(line.length <= 78, `header line too long: ${line.length}`);
  assert.equal(decodeWords(lp.name.slice(6, -1).replace(/\r\n /g, " ")), long);
  for (const w of encodeWords(long).split(" ")) assert.ok(w.length <= 75, "encoded word at most 75 characters");

  // Every form decodes back to the same name through the parser.
  for (const name of ["Résumé – Sam Rivera.docx", long, "4% addendum.pdf", "日本語の資料.xlsx", 'my "best" file.pdf']) {
    const raw = buildMime({ ...base, html: "x", files: [{ filename: name, mimeType: "application/octet-stream", data: bytes("x") }] });
    assert.equal(parseMime(raw).files[0].filename, name.replace(/[\\/]/g, "_"));
  }
});

test("content types are reduced to a plain type/subtype", () => {
  const raw = buildMime({ ...base, html: "x", files: [{ filename: "a.bin", mimeType: 'text/html"; evil=1\r\nBcc: x@y.z', data: bytes("x") }] });
  assert.doesNotMatch(raw, /Bcc: x@y\.z/);
  assert.match(raw, /Content-Type: application\/octet-stream; name="a\.bin"/);
});

test("25 MB limit, counted on the files' bytes", () => {
  assert.equal(MAX_ATTACH_BYTES, 25_000_000);
  assert.equal(overLimit(25_000_000), null);
  assert.match(overLimit(25_000_001) || "", /up to 25 MB in total \(Gmail's limit\)\. These come to 25\.0 MB/);
  assert.match(overLimit(31_200_000) || "", /31\.2 MB/);
  // The biggest allowed email still fits Gmail's 35 MB message limit once encoded.
  const big: MimeFile = { filename: "big.bin", mimeType: "application/octet-stream", data: new Uint8Array(MAX_ATTACH_BYTES) };
  const raw = buildMime({ ...base, html: "<p>big</p>", files: [big] });
  assert.ok(raw.length < 35_000_000, `encoded size ${raw.length}`);
});

const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
  to: [{ name: "Riley Chen", email: "rchen@example.com" }],
  cc: [{ name: "Casey", email: "cwong@example.com" }, { name: "", email: "alex.morgan@example.net" }],
  bcc: [{ name: "Jordan", email: "jordan@example.com" }],
  subject: "Contract",
  html: '<p>Signed copy attached. Here is the <a href="https://example.com/plan">plan</a>.</p><img data-sm-cid="f1abc" src="blob:http://localhost/123" alt="">',
  snippetIds: [],
  track: true,
  ...over,
});

test("tracked send: the Sent copy and every recipient's copy carry the same files", () => {
  let n = 0;
  const plan = planSeparateSend(me, mail(), "https://mail.example.com", { id: () => `id${++n}xxxxxxxx`, date: new Date("2026-10-23T12:00:00Z"), files: [photo, pdf] });
  assert.deepEqual(plan.copies.map((c) => c.rcpt), ["rchen@example.com", "cwong@example.com", "alex.morgan@example.net", "jordan@example.com"]);
  for (const raw of [plan.clean, ...plan.copies.map((c) => c.mime)]) {
    const p = parseMime(raw);
    assert.deepEqual(p.files.map((f) => f.filename), ["whiteboard.png", "Proposal.pdf"]);
    assert.deepEqual(Buffer.from(p.files[1].data), Buffer.from(pdf.data));
    assert.deepEqual(Buffer.from(p.files[0].data), Buffer.from(photo.data));
    // The picture in the text points at its part; the composer's attribute and blob: address are gone.
    assert.match(p.html, /<img src="cid:f1abc" alt="">/);
    assert.doesNotMatch(p.html, /data-sm-cid|blob:/);
    assert.match(raw, /\r\nContent-Type: multipart\/mixed; boundary="sm_/);
  }
  // Each recipient copy keeps its own tracker and tracked links next to the files.
  for (const c of plan.copies.filter((x) => x.trackedId)) {
    const html = parseMime(c.mime).html;
    assert.ok(html.includes(`https://mail.example.com/t/${c.trackedId}.gif`));
    assert.ok(html.includes(`https://mail.example.com/c/${c.trackedId}/0`));
  }
  assert.doesNotMatch(parseMime(plan.clean).html, /\/t\/[^"]+\.gif/);
  // Bcc stays off the recipients' copies, files or not.
  for (const c of plan.copies) assert.doesNotMatch(c.mime, /\r\nBcc:/);
});

test("untracked and draft MIME carry the files too", () => {
  const raw = mimeFor(me, mail({ track: false }), { files: [pdf] });
  assert.deepEqual(parseMime(raw).files.map((f) => f.filename), ["Proposal.pdf"]);
});

test("the request's file list is checked: only well-formed upload keys and Gmail parts", () => {
  const files = cleanFiles([
    { id: "f1", filename: "a.pdf", mimeType: "application/pdf", size: 10, source: { kind: "upload", key: "compose/abc/x/a.pdf" } },
    { id: "f2", filename: "b.pdf", mimeType: "application/pdf", size: 10, source: { kind: "upload", key: "compose/abc/../../secret" } },
    { id: "f3", filename: "c.png", mimeType: "image/png", size: 10, inline: true, source: { kind: "gmail", messageId: "18f2a9c0d1e2f3a4", partId: "1.2" } },
    { id: "f4", filename: "d", source: { kind: "gmail", messageId: "x/../y", partId: "1" } },
    { id: "bad id!", filename: "e", source: { kind: "upload", key: "compose/a/b/e" } },
    { id: "image001.png@01DA1234.5678", filename: "logo.png", source: { kind: "gmail", messageId: "18f2a9c0d1e2f3a4", partId: "3" } },
    { id: "f5", filename: "f", source: { kind: "url", url: "https://evil.example/x" } },
  ]);
  assert.deepEqual(files.map((f) => f.id), ["f1", "f3", "image001.png@01DA1234.5678"]);
  assert.equal(files[1].inline, true);
  assert.equal(validOutgoing({ to: [], attachments: "nope" }).attachments!.length, 0);
});

test("pictures in the text: composer form to cid: and back", () => {
  const html = '<p>a</p><img src="blob:x" data-sm-cid="f1" style="max-width:100%"><img src="https://x.com/a.png">';
  assert.deepEqual([...inlineIds(html)], ["f1"]);
  assert.equal(cidImages(html), '<p>a</p><img src="cid:f1" style="max-width:100%"><img src="https://x.com/a.png">');
  const back = cidToComposer('<img alt="" src="cid:ii_123">', (id) => (id === "ii_123" ? "/api/attachments/m1/2" : null));
  assert.equal(back, '<img alt="" src="/api/attachments/m1/2" data-sm-cid="ii_123">');
  assert.equal(cidToComposer('<img src="cid:gone">', () => null), '<img src="cid:gone">');
});

test("pictures in a forwarded email go out as parts of the forward", () => {
  const q = quotedImages('<div class="gmail_quote"><img src="/api/attachments/18f2a9c0d1e2f3a4/1.2?account=a%40b.com" width="200"><img src="https://cdn.x.com/logo.png"></div>');
  assert.equal(q.html, '<div class="gmail_quote"><img data-sm-cid="q.18f2a9c0d1e2f3a4.1.2" width="200"><img src="https://cdn.x.com/logo.png"></div>');
  assert.deepEqual(q.files.map((f) => [f.id, f.source]), [["q.18f2a9c0d1e2f3a4.1.2", { kind: "gmail", messageId: "18f2a9c0d1e2f3a4", partId: "1.2" }]]);
  assert.equal(cidImages(q.html), '<div class="gmail_quote"><img src="cid:q.18f2a9c0d1e2f3a4.1.2" width="200"><img src="https://cdn.x.com/logo.png"></div>');
});
