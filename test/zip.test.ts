import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, dosDateTime, uniqueNames, ZipWriter } from "../lib/zip.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

function build(files: [string, Uint8Array][], when = new Date(2026, 10, 9, 13, 5, 30)): Uint8Array {
  const z = new ZipWriter(when);
  const parts = files.flatMap(([n, d]) => z.add(n, d));
  parts.push(z.finish());
  return Buffer.concat(parts);
}

// Reads the archive back through its central directory, the way unzip tools do.
function read(zip: Uint8Array): { name: string; data: Uint8Array; crc: number; flags: number; date: number; time: number }[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50);
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  assert.equal(p + v.getUint32(end + 12, true), end, "directory runs up to the end record");
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(v.getUint32(p, true), 0x02014b50);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const size = v.getUint32(p + 20, true);
    const local = v.getUint32(p + 42, true);
    assert.equal(v.getUint32(local, true), 0x04034b50);
    assert.equal(v.getUint16(local + 8, true), 0, "stored");
    const lname = v.getUint16(local + 26, true);
    const start = local + 30 + lname + v.getUint16(local + 28, true);
    out.push({
      name: new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen)),
      data: zip.subarray(start, start + size),
      crc: v.getUint32(p + 16, true),
      flags: v.getUint16(p + 8, true),
      date: v.getUint16(p + 14, true),
      time: v.getUint16(p + 12, true),
    });
    p += 46 + nameLen + extraLen;
  }
  return out;
}

test("crc32 is the standard one", () => {
  assert.equal(crc32(bytes("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
  const zcrc = (zlib as unknown as { crc32?: (d: Uint8Array) => number }).crc32;
  if (zcrc) for (const s of ["", "a", "Résumé – Sam.docx", "x".repeat(10_000)]) assert.equal(crc32(bytes(s)), zcrc(bytes(s)));
});

test("files come back out byte for byte, names in UTF-8", () => {
  const pdf = new Uint8Array(70_000).map((_, i) => (i * 31) & 0xff);
  const zip = build([
    ["2025 Personal Tax Return.pdf", pdf],
    ["Résumé – Sam.docx", bytes("hello")],
    ["empty.txt", new Uint8Array()],
  ]);
  const files = read(zip);
  assert.deepEqual(files.map((f) => f.name), ["2025 Personal Tax Return.pdf", "Résumé – Sam.docx", "empty.txt"]);
  assert.deepEqual([...files[0].data], [...pdf]);
  assert.equal(new TextDecoder().decode(files[1].data), "hello");
  for (const f of files) {
    assert.equal(f.crc, crc32(f.data));
    assert.equal(f.flags & 0x0800, 0x0800);
  }
  assert.deepEqual({ date: files[0].date, time: files[0].time }, dosDateTime(new Date(2026, 10, 9, 13, 5, 30)));
});

test("an empty archive is just the end record", () => {
  const zip = build([]);
  assert.equal(zip.length, 22);
  assert.deepEqual(read(zip), []);
});

test("the system's unzip accepts it", (t) => {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
  } catch {
    return t.skip("no unzip here");
  }
  const dir = mkdtempSync(join(tmpdir(), "sm-zip-"));
  try {
    writeFileSync(join(dir, "a.zip"), build([["one.pdf", bytes("%PDF-1.4 one")], ["two.csv", bytes("a,b\n1,2\n")], ["Résumé – Sam.docx", bytes("hi")]]));
    execFileSync("unzip", ["-tq", join(dir, "a.zip")], { stdio: "ignore" });
    execFileSync("unzip", ["-qo", join(dir, "a.zip"), "two.csv", "-d", join(dir, "out")], { stdio: "ignore" });
    assert.equal(readFileSync(join(dir, "out", "two.csv"), "utf8"), "a,b\n1,2\n");
    // The name survives, not just the bytes: with Info-ZIP built with Unicode support (Linux, CI), or
    // with ditto, which Finder's Archive Utility uses (macOS's own unzip has no Unicode support).
    if (/UNICODE_SUPPORT/.test(execFileSync("unzip", ["-v"], { encoding: "utf8" }))) {
      // Names outside ASCII need a UTF-8 locale, which a bare environment doesn't have.
      execFileSync("unzip", ["-qo", join(dir, "a.zip"), "-d", join(dir, "out")], { stdio: "ignore", env: { ...process.env, LC_ALL: "C.UTF-8" } });
      assert.equal(readFileSync(join(dir, "out", "Résumé – Sam.docx"), "utf8"), "hi");
    }
    if (process.platform === "darwin") {
      execFileSync("ditto", ["-x", "-k", join(dir, "a.zip"), join(dir, "finder")], { stdio: "ignore" });
      assert.equal(readFileSync(join(dir, "finder", "Résumé – Sam.docx"), "utf8"), "hi");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DOS dates start at 1980", () => {
  assert.deepEqual(dosDateTime(new Date(1970, 0, 1, 0, 0, 0)), { time: 0, date: (0 << 9) | (1 << 5) | 1 });
});

test("names in one archive never collide", () => {
  assert.deepEqual(uniqueNames(["scan.pdf", "Scan.pdf", "scan.pdf", "notes", "notes", "scan (2).pdf"]), ["scan.pdf", "Scan (2).pdf", "scan (3).pdf", "notes", "notes (2)", "scan (2) (2).pdf"]);
});
