// The Mac app's Check for Updates… (desktop/update.mjs) and its publisher (desktop/publish.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  safeUrl,
  pickFeed,
  compareVersions,
  nextPatch,
  readFeed,
  verdict,
  bundleOf,
  placeProblem,
  stageOf,
  teamOf,
  checkFeed,
  download,
  stage,
  swapIn,
  // @ts-expect-error plain ESM module of the Mac app, no types
} from "../desktop/update.mjs";
// @ts-expect-error plain ESM module of the Mac app, no types
import { publishProblem, mergeFeed, signingOf } from "../desktop/publish.mjs";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const FEED = "https://downloads.example.com/angel-mail/mac/latest.json";

test("addresses: https, or http on this Mac only; relative ones resolve against the feed", () => {
  assert.equal(safeUrl("https://downloads.example.com/x.zip"), "https://downloads.example.com/x.zip");
  assert.equal(safeUrl("http://127.0.0.1:8123/latest.json"), "http://127.0.0.1:8123/latest.json");
  assert.equal(safeUrl("http://localhost/latest.json"), "http://localhost/latest.json");
  assert.equal(safeUrl("http://downloads.example.com/x.zip"), null);
  assert.equal(safeUrl("https://me:pw@downloads.example.com/x.zip"), null);
  assert.equal(safeUrl("file:///etc/passwd"), null);
  assert.equal(safeUrl("not a url"), null);
  assert.equal(safeUrl("Angel-Mail-0.2.0-arm64.zip", FEED), "https://downloads.example.com/angel-mail/mac/Angel-Mail-0.2.0-arm64.zip");
  assert.equal(safeUrl("http://downloads.example.com/x.zip", FEED), null);
});

test("which feed: SM_UPDATE_URL, then update-url.txt, else none", () => {
  assert.deepEqual(pickFeed({ env: { SM_UPDATE_URL: FEED }, fileText: "https://other.example.com/f.json" }), { url: FEED, from: "SM_UPDATE_URL" });
  assert.deepEqual(pickFeed({ env: {}, fileText: `\n  ${FEED}  \n` }), { url: FEED, from: "update-url.txt" });
  assert.deepEqual(pickFeed({ env: {}, fileText: "" }), { url: null, from: null });
  assert.match(pickFeed({ env: { SM_UPDATE_URL: "http://example.com/f.json" } }).error, /https/);
  assert.match(pickFeed({ env: {}, fileText: "ftp://example.com/f.json" }).error, /update-url\.txt/);
});

test("versions compare by number, a prerelease before its release", () => {
  assert.ok(compareVersions("0.2.0", "0.1.9") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
  assert.equal(compareVersions("v1.2.3", "1.2.3"), 0);
  assert.ok(compareVersions("1.0.0-beta.1", "1.0.0") < 0);
  assert.ok(compareVersions("1.0.0", "1.0.0-beta.1") > 0);
  assert.ok(compareVersions("1.0.0-beta.2", "1.0.0-beta.1") > 0);
  assert.throws(() => compareVersions("latest", "1.0.0"), /Not a version/);
  assert.equal(nextPatch("0.1.0", "0.2.3"), "0.2.4");
  assert.equal(nextPatch(), "0.0.1");
});

test("the feed: this Mac's own build, else a universal one, else none; malformed is refused", () => {
  const file = { url: "Angel-Mail-0.2.0-arm64.zip", sha256: "A".repeat(64), size: 1000 };
  const feed = readFeed({ version: "0.2.0", notes: " Faster start ", files: { arm64: file } }, { arch: "arm64", feedUrl: FEED });
  assert.deepEqual(feed, {
    ok: true,
    version: "0.2.0",
    notes: "Faster start",
    file: { arch: "arm64", url: "https://downloads.example.com/angel-mail/mac/Angel-Mail-0.2.0-arm64.zip", sha256: "a".repeat(64), size: 1000 },
  });
  assert.equal(readFeed({ version: "0.2.0", files: { universal: file } }, { arch: "x64", feedUrl: FEED }).file.arch, "universal");
  assert.equal(readFeed({ version: "0.2.0", files: { arm64: file } }, { arch: "x64", feedUrl: FEED }).file, null);
  assert.equal(readFeed(null, { arch: "arm64", feedUrl: FEED }).ok, false);
  assert.equal(readFeed({ files: {} }, { arch: "arm64", feedUrl: FEED }).ok, false);
  assert.match(readFeed({ version: "0.2.0", files: { arm64: { ...file, url: "http://evil.example.com/x.zip" } } }, { arch: "arm64", feedUrl: FEED }).error, /https/);
  assert.match(readFeed({ version: "0.2.0", files: { arm64: { ...file, sha256: "abc" } } }, { arch: "arm64", feedUrl: FEED }).error, /SHA-256/);
  assert.match(readFeed({ version: "0.2.0", files: { arm64: { ...file, size: -1 } } }, { arch: "arm64", feedUrl: FEED }).error, /size/);
});

test("what a check means: up to date, out but not for this Mac, or an update", () => {
  const f = { ok: true, version: "0.2.0", notes: "", file: { arch: "arm64", url: FEED, sha256: "a".repeat(64), size: 1 } };
  assert.deepEqual(verdict(f, "0.2.0"), { state: "current", version: "0.2.0" });
  assert.equal(verdict(f, "0.3.0").state, "current");
  assert.equal(verdict({ ...f, file: null }, "0.1.0").state, "no-build");
  assert.equal(verdict(f, "0.1.0").state, "available");
});

test("the app's own place, and when it can't replace itself", () => {
  assert.equal(bundleOf("/Applications/Angel Mail.app/Contents/MacOS/Angel Mail"), "/Applications/Angel Mail.app");
  assert.equal(bundleOf("/Users/x/node_modules/electron/dist/Electron"), null);
  assert.equal(bundleOf(""), null);
  assert.equal(stageOf("/Applications/Angel Mail.app"), "/Applications/.angel-mail-update");
  assert.equal(placeProblem("/Applications/Angel Mail.app", { writable: true }), null);
  assert.match(placeProblem("/private/var/folders/x/AppTranslocation/ABC/d/Angel Mail.app", { writable: true }), /Applications folder/);
  assert.match(placeProblem("/Volumes/Angel Mail/Angel Mail.app", { writable: false }), /can't write/);
  assert.match(placeProblem(null, { writable: true }), /packaged/);
});

test("the signing team, from codesign -dv", () => {
  assert.equal(teamOf("Identifier=com.example.angelmail\nTeamIdentifier=ABCDE12345\n"), "ABCDE12345");
  assert.equal(teamOf("Signature=adhoc\nTeamIdentifier=not set\n"), null);
  assert.equal(teamOf(""), null);
});

// A stand-in for fetch that serves fixed bodies by address.
function fakeFetch(routes: Record<string, { status?: number; body: Buffer | string }>) {
  return async (url: string) => {
    const r = routes[url.replace(/[?&]t=\d+$/, "")];
    if (!r) return new Response("missing", { status: 404 });
    return new Response(new Uint8Array(Buffer.from(r.body)), { status: r.status ?? 200 });
  };
}

test("check: reads the feed and says what to do", async () => {
  const zip = Buffer.from("zip bytes");
  const feed = { version: "0.2.0", files: { arm64: { url: "a.zip", sha256: sha(zip), size: zip.length } } };
  const get = fakeFetch({ [FEED]: { body: JSON.stringify(feed) } });
  assert.equal((await checkFeed({ feedUrl: FEED, current: "0.1.0", arch: "arm64", fetch: get })).state, "available");
  assert.equal((await checkFeed({ feedUrl: FEED, current: "0.2.0", arch: "arm64", fetch: get })).state, "current");
  await assert.rejects(checkFeed({ feedUrl: FEED, current: "0.1.0", arch: "arm64", fetch: fakeFetch({}) }), /404/);
  await assert.rejects(checkFeed({ feedUrl: FEED, current: "0.1.0", arch: "arm64", fetch: fakeFetch({ [FEED]: { body: "<html>" } }) }), /isn't JSON/);
  // No network: said plainly, not as Chromium's error code.
  const offline = async () => {
    throw new Error("net::ERR_CONNECTION_REFUSED");
  };
  await assert.rejects(checkFeed({ feedUrl: FEED, current: "0.1.0", arch: "arm64", fetch: offline }), /Couldn't reach the update server/);
});

test("download: kept only when size and SHA-256 match", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sm-update-"));
  try {
    const body = Buffer.alloc(200_000, 7);
    const url = "https://downloads.example.com/a.zip";
    const get = fakeFetch({ [url]: { body } });
    const seen: number[] = [];
    const dest = join(dir, "a.zip");
    await download({ url, sha256: sha(body), size: body.length }, dest, { fetch: get, onProgress: (p: number) => seen.push(p) });
    assert.deepEqual(readFileSync(dest), body);
    assert.equal(seen.at(-1), 1);
    await assert.rejects(download({ url, sha256: "0".repeat(64), size: body.length }, join(dir, "b.zip"), { fetch: get }), /SHA-256/);
    assert.equal(existsSync(join(dir, "b.zip")), false);
    await assert.rejects(download({ url, sha256: sha(body), size: body.length - 1 }, join(dir, "c.zip"), { fetch: get }), /bigger/);
    await assert.rejects(download({ url, sha256: sha(body), size: body.length + 1 }, join(dir, "d.zip"), { fetch: get }), /early/);
    assert.equal(existsSync(join(dir, "c.zip")) || existsSync(join(dir, "d.zip")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A tiny .app with an Info.plist, as ditto and plutil see a real one (macOS only).
function fakeApp(dir: string, id: string, version: string) {
  const app = join(dir, "Angel Mail.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Angel Mail"), `v${version}`);
  const plist = join(app, "Contents", "Info.plist");
  execFileSync("/usr/bin/plutil", ["-create", "xml1", plist]);
  execFileSync("/usr/bin/plutil", ["-insert", "CFBundleIdentifier", "-string", id, plist]);
  execFileSync("/usr/bin/plutil", ["-insert", "CFBundleShortVersionString", "-string", version, plist]);
  return app;
}

test("stage and swap: the checked build goes in place of the app, the old one goes away", { skip: process.platform !== "darwin" }, async () => {
  const root = mkdtempSync(join(tmpdir(), "sm-swap-"));
  try {
    const apps = join(root, "Applications");
    mkdirSync(apps);
    const bundle = fakeApp(apps, "com.example.angelmail", "0.1.0");
    const build = join(root, "build");
    mkdirSync(build);
    const zipOf = (id: string, v: string) => {
      const d = mkdtempSync(join(build, "b-"));
      const zip = join(build, `${id}-${v}.zip`);
      execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", fakeApp(d, id, v), zip]);
      return zip;
    };
    assert.throws(() => stage({ zip: zipOf("com.example.other", "0.2.0"), bundle, version: "0.2.0" }), /different app/);
    assert.throws(() => stage({ zip: zipOf("com.example.angelmail", "0.1.5"), bundle, version: "0.2.0" }), /isn't version 0\.2\.0/);
    const staged = stage({ zip: zipOf("com.example.angelmail", "0.2.0"), bundle, version: "0.2.0" });
    // Nothing changes until the swap.
    assert.equal(readFileSync(join(bundle, "Contents", "MacOS", "Angel Mail"), "utf8"), "v0.1.0");
    swapIn({ bundle, staged });
    assert.equal(readFileSync(join(bundle, "Contents", "MacOS", "Angel Mail"), "utf8"), "v0.2.0");
    // The staging folder (with the old copy) is removed in the background.
    for (let i = 0; i < 50 && existsSync(stageOf(bundle)); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(existsSync(stageOf(bundle)), false);
    assert.throws(() => swapIn({ bundle, staged }), /gone/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("publish: only a newer version, or the same one for another arch", () => {
  assert.equal(publishProblem(null, { version: "0.1.0", arch: "arm64" }), null);
  assert.equal(publishProblem({ version: "0.0.0", files: {} }, { version: "0.1.0", arch: "arm64" }), null);
  const out = { version: "0.2.0", files: { arm64: {} } };
  assert.equal(publishProblem(out, { version: "0.2.1", arch: "arm64" }), null);
  assert.equal(publishProblem(out, { version: "0.2.0", arch: "x64" }), null);
  assert.match(publishProblem(out, { version: "0.2.0", arch: "arm64" }), /already out for arm64.*0\.2\.1/);
  assert.match(publishProblem(out, { version: "0.1.0", arch: "arm64" }), /0\.2\.1 or higher/);
  assert.match(publishProblem(out, { version: "next", arch: "arm64" }), /isn't a version/);
});

test("publish: a newer version starts the feed over, the same one adds its arch", () => {
  const a = { url: "a.zip", sha256: "a".repeat(64), size: 1 };
  const b = { url: "b.zip", sha256: "b".repeat(64), size: 2 };
  const first = mergeFeed(null, { version: "0.2.0", arch: "arm64", file: a, notes: "Updates", commit: "abc1234", at: "t1" });
  assert.deepEqual(first, { version: "0.2.0", notes: "Updates", commit: "abc1234", published: "t1", files: { arm64: a } });
  const both = mergeFeed(first, { version: "0.2.0", arch: "x64", file: b, at: "t2" });
  assert.deepEqual(both.files, { arm64: a, x64: b });
  assert.equal(both.notes, "Updates");
  const next = mergeFeed(both, { version: "0.3.0", arch: "x64", file: b, at: "t3" });
  assert.deepEqual([next.files, next.notes], [{ x64: b }, ""]);
  // What publish writes, the app reads.
  assert.equal(readFeed(first, { arch: "arm64", feedUrl: FEED }).ok, true);
  const signed = mergeFeed(null, { version: "0.2.0", arch: "universal", file: a, team: "ABCDE12345", at: "t4" });
  assert.equal(signed.team, "ABCDE12345");
  assert.equal(readFeed(signed, { arch: "arm64", feedUrl: FEED }).file.arch, "universal");
});

test("publish: installed copies are signed, so an unsigned or other team's build never goes out", () => {
  const out = { version: "0.2.0", team: "ABCDE12345", files: { universal: {} } };
  assert.equal(publishProblem(out, { version: "0.3.0", arch: "universal", team: "ABCDE12345", unsignedOk: false }), null);
  assert.match(publishProblem(out, { version: "0.3.0", arch: "universal", team: "ZZZZZ99999", unsignedOk: false }), /team ABCDE12345, this one by ZZZZZ99999/);
  assert.match(publishProblem(out, { version: "0.3.0", arch: "universal", team: null, unsignedOk: true }), /not at all/);
  assert.match(publishProblem(null, { version: "0.1.0", arch: "universal", team: null, unsignedOk: false }), /unsigned.*--unsigned/);
  // A folder of your own takes an unsigned build over an unsigned one.
  assert.equal(publishProblem({ version: "0.1.0", files: {} }, { version: "0.1.1", arch: "arm64", team: null }), null);
});

test("publish: how it signs", () => {
  const key = { APPLE_API_KEY: "/k.p8", APPLE_API_KEY_ID: "K", APPLE_API_ISSUER: "I" };
  assert.deepEqual(signingOf({ MAC_SIGN_IDENTITY: "Developer ID Application: X (T)", ...key }), { how: "identity" });
  assert.deepEqual(signingOf({ DEVELOPMENT_TEAM: "ABCDE12345", ...key }), { how: "xcode", team: "ABCDE12345" });
  assert.deepEqual(signingOf(key, "// mine\nDEVELOPMENT_TEAM = FGHIJ67890\n"), { how: "xcode", team: "FGHIJ67890" });
  assert.deepEqual(signingOf({ DEVELOPMENT_TEAM: "ABCDE12345" }), { how: "none" });
  assert.deepEqual(signingOf({}, "DEVELOPMENT_TEAM = FGHIJ67890"), { how: "none" });
});
