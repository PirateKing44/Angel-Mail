import { test } from "node:test";
import assert from "node:assert/strict";
import type { Attachment, Message } from "../lib/types.ts";
import { allFiles, dayKey, dayLabel, filesByDay, parseFileRefs, zipName, zipUrl } from "../lib/threadfiles.ts";

const TZ = "America/New_York";
const at = (iso: string) => Date.parse(iso);
const file = (messageId: string, partId: string, filename: string): Attachment => ({
  messageId,
  partId,
  attachmentId: "x",
  filename,
  mimeType: "application/pdf",
  size: 1000,
  url: `/api/attachments/${messageId}/${partId}?account=alex%40example.com`,
});
function msg(id: string, iso: string, files: string[], extra: Partial<Message> = {}): Message {
  return {
    id,
    date: at(iso),
    from: { name: "Brinky Qiu", email: "brinky@cpa.example" },
    fromMe: false,
    attachments: files.map((f, i) => file(id, String(i + 1), f)),
    ...extra,
  } as Message;
}

test("files are grouped by the day they were sent, newest day first", () => {
  const days = filesByDay(
    [
      msg("m1", "2026-11-04T15:00:00Z", ["Personal return.pdf", "S Corp return.pdf"]),
      msg("m2", "2026-11-05T12:00:00Z", []),
      msg("m3", "2026-11-09T14:00:00Z", ["Signed 8879.pdf"]),
      msg("m4", "2026-11-09T18:00:00Z", ["Engagement letter.pdf"]),
      msg("m5", "2026-11-10T02:00:00Z", ["Late.pdf"]), // 9 pm on Nov 9 in New York
    ],
    TZ,
  );
  assert.deepEqual(
    days.map((d) => [d.day, d.files.map((f) => f.attachment.filename)]),
    [
      ["2026-11-09", ["Late.pdf", "Engagement letter.pdf", "Signed 8879.pdf"]],
      ["2026-11-04", ["Personal return.pdf", "S Corp return.pdf"]],
    ],
  );
  assert.equal(allFiles(days).length, 5);
  assert.equal(days[0].files[0].from.email, "brinky@cpa.example");
});

test("a conversation without files has no days; reminder notes are skipped", () => {
  assert.deepEqual(filesByDay([msg("m1", "2026-11-04T15:00:00Z", [])], TZ), []);
  assert.deepEqual(filesByDay([msg("m1", "2026-11-04T15:00:00Z", ["a.pdf"], { reminderNote: true } as Partial<Message>)], TZ), []);
});

test("days read as people say them", () => {
  const now = at("2026-11-09T17:00:00Z");
  assert.equal(dayKey(at("2026-11-10T02:00:00Z"), TZ), "2026-11-09");
  assert.equal(dayLabel(at("2026-11-09T13:00:00Z"), now, TZ), "Today");
  assert.equal(dayLabel(at("2026-11-08T13:00:00Z"), now, TZ), "Yesterday");
  assert.equal(dayLabel(at("2026-11-04T15:00:00Z"), now, TZ), "Wed, Nov 4");
  assert.equal(dayLabel(at("2025-12-29T15:00:00Z"), now, TZ), "Mon, Dec 29, 2025");
});

test("the zip link names its files and the inbox they came from", () => {
  const url = zipUrl([file("18f2a", "2", "a.pdf"), file("18f2b", "1.3", "b.pdf")], zipName("2025 Tax Returns", "Wed, Nov 4"));
  const q = new URL(url, "https://x.example").searchParams;
  assert.equal(q.get("account"), "alex@example.com");
  assert.equal(q.get("files"), "18f2a:2,18f2b:1.3");
  assert.equal(q.get("name"), "2025 Tax Returns - Wed Nov 4.zip");
  assert.deepEqual(parseFileRefs(q.get("files")), [
    { messageId: "18f2a", partId: "2" },
    { messageId: "18f2b", partId: "1.3" },
  ]);
  assert.equal(zipName("a/b: c?"), "a b c.zip");
  assert.equal(zipName(""), "Attachments.zip");
});

test("the route takes only plain ids, each once, and not too many", () => {
  assert.equal(parseFileRefs(null), null);
  assert.equal(parseFileRefs(""), null);
  assert.equal(parseFileRefs("../x:1"), null);
  assert.equal(parseFileRefs("abc:1/2"), null);
  assert.equal(parseFileRefs("abc"), null);
  assert.deepEqual(parseFileRefs("abc:1,abc:1"), [{ messageId: "abc", partId: "1" }]);
  assert.equal(parseFileRefs(Array.from({ length: 51 }, (_, i) => `m${i}:1`).join(",")), null);
  assert.equal(parseFileRefs(Array.from({ length: 50 }, (_, i) => `m${i}:1`).join(","))?.length, 50);
});
