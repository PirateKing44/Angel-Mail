// Angel Mail → Check for Updates… (roadmap DIST.2). The app reads one small JSON file, the update feed,
// and when it names a newer version it downloads that build's .zip, checks it and puts it in place of
// this app the next time the app restarts. Electron's own updater (Squirrel.Mac) needs a Developer ID
// and its own server format; this one reads a plain file in the public download store, and also
// updates the unsigned builds people make for themselves.
//
// The feed (written by publish.mjs, beside the .zip files):
//   { "version": "0.2.0", "notes": "…", "commit": "abc1234", "published": "2026-11-06T…", "team": "ABCDE12345",
//     "files": { "universal": { "url": "Angel-Mail-0.2.0-universal.zip", "sha256": "…", "size": 123 } } }
// A file's url may be relative to the feed's own address.
//
// Where the feed is: SM_UPDATE_URL in env, else update-url.txt beside main.mjs (git-ignored; written
// by publish.mjs, baked in by release.mjs). Without either, the menu says the build has none.
//
// What is trusted: the feed only over https (http only on this Mac, for trying it); the .zip only when
// its SHA-256 and size match the feed's; the app inside only when it has this app's bundle id and the
// feed's version, and, when this app is signed by a team, a valid signature from the same team.
// Pure parts are tested in test/desktop-update.test.ts; the rest runs only in the packaged app.
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { finished } from "node:stream/promises";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

// An address the app may fetch from: https, or http on this Mac. No user:password in it.
export function safeUrl(raw, base) {
  let u;
  try {
    u = base ? new URL(String(raw || "").trim(), base) : new URL(String(raw || "").trim());
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname))) return u.href;
  return null;
}

// Which feed this build reads: SM_UPDATE_URL, else update-url.txt's first line.
export function pickFeed({ env = {}, fileText = "" } = {}) {
  const fromEnv = String(env.SM_UPDATE_URL || "").trim();
  if (fromEnv) return safeUrl(fromEnv) ? { url: safeUrl(fromEnv), from: "SM_UPDATE_URL" } : { url: null, from: "SM_UPDATE_URL", error: "SM_UPDATE_URL isn't an https address." };
  const line = String(fileText || "").split("\n").map((l) => l.trim()).find(Boolean) || "";
  if (!line) return { url: null, from: null };
  return safeUrl(line) ? { url: safeUrl(line), from: "update-url.txt" } : { url: null, from: "update-url.txt", error: "update-url.txt isn't an https address." };
}

// Versions are x.y.z with an optional -prerelease (which comes before the release itself).
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || "").trim());
  return m ? { nums: [+m[1], +m[2], +m[3]], pre: m[4] || "" } : null;
}

// < 0 when a is older than b, 0 when the same, > 0 when newer. Unreadable versions throw.
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

// The next patch version after the given ones (publish.mjs suggests it).
export function nextPatch(...versions) {
  const top = versions.filter((v) => parseVersion(v)).sort(compareVersions).pop() || "0.0.0";
  const [a, b, c] = parseVersion(top).nums;
  return `${a}.${b}.${c + 1}`;
}

// The feed as this Mac reads it: the version and the one file for this Mac (its own arch, else a
// universal build). Anything malformed is refused with a reason, never half-used.
export function readFeed(json, { arch, feedUrl }) {
  if (!json || typeof json !== "object") return { ok: false, error: "The update feed isn't JSON." };
  if (!parseVersion(json.version)) return { ok: false, error: "The update feed has no version." };
  const files = json.files && typeof json.files === "object" ? json.files : {};
  const name = files[arch] ? arch : files.universal ? "universal" : null;
  const notes = typeof json.notes === "string" ? json.notes.trim().slice(0, 2000) : "";
  const base = { ok: true, version: String(json.version).trim().replace(/^v/, ""), notes };
  if (!name) return { ...base, file: null };
  const f = files[name];
  const url = safeUrl(f?.url, feedUrl);
  if (!url) return { ok: false, error: "The update's download address isn't https." };
  if (!/^[0-9a-f]{64}$/i.test(String(f.sha256 || ""))) return { ok: false, error: "The update has no SHA-256." };
  if (!Number.isSafeInteger(f.size) || f.size <= 0) return { ok: false, error: "The update has no size." };
  return { ...base, file: { arch: name, url, sha256: f.sha256.toLowerCase(), size: f.size } };
}

// What a check means for this Mac: nothing newer, newer but no build for this Mac, or an update.
export function verdict(feed, current) {
  if (compareVersions(feed.version, current) <= 0) return { state: "current", version: current };
  if (!feed.file) return { state: "no-build", version: feed.version };
  return { state: "available", version: feed.version, notes: feed.notes, file: feed.file };
}

// The .app this process runs from (…/Angel Mail.app/Contents/MacOS/Angel Mail), or null.
export function bundleOf(exePath) {
  const parts = String(exePath || "").split("/");
  const i = parts.length - 3;
  if (i < 1 || parts[i + 1] !== "MacOS" || parts[i] !== "Contents" || !parts[i - 1].endsWith(".app")) return null;
  return parts.slice(0, i).join("/");
}

// Why this copy can't replace itself, or null. Gatekeeper runs an app opened straight from Downloads
// from a hidden read-only copy (App Translocation); a .dmg is read-only too.
export function placeProblem(bundle, { writable }) {
  if (!bundle) return "This isn't a packaged app.";
  if (bundle.includes("/AppTranslocation/")) return "Move Angel Mail to your Applications folder first, then open it from there.";
  if (!writable) return `Angel Mail can't write to ${dirname(bundle)}. Move it to your Applications folder first.`;
  return null;
}

// The staging folder sits beside the app, on the same disk, so the swap is two renames.
export const stageOf = (bundle) => join(dirname(bundle), ".angel-mail-update");

// The team that signed an app, from `codesign -dv` (null when ad hoc or unsigned).
export function teamOf(codesignOutput) {
  const m = /^TeamIdentifier=(\S+)$/m.exec(String(codesignOutput || ""));
  return m && m[1] !== "not" ? m[1] : null;
}

// ---- Below here runs in the packaged app (main.mjs) and publish.mjs. ----

export const OFFLINE = "Couldn't reach the update server. Check your internet connection and try again.";

// Read the feed. `fetch` is Electron's net.fetch in the app (the system's proxy settings).
export async function checkFeed({ feedUrl, current, arch, fetch: get = fetch }) {
  const res = await get(`${feedUrl}${feedUrl.includes("?") ? "&" : "?"}t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(15000) }).catch(() => {
    throw new Error(OFFLINE);
  });
  if (!res.ok) throw new Error(`The update feed answered ${res.status}.`);
  const feed = readFeed(await res.json().catch(() => null), { arch, feedUrl });
  if (!feed.ok) throw new Error(feed.error);
  return verdict(feed, current);
}

// Download to `dest`, hashing as it goes; refuse a wrong size or hash (the file is removed).
export async function download(file, dest, { fetch: get = fetch, onProgress = () => {} } = {}) {
  const res = await get(file.url, { cache: "no-store" }).catch(() => {
    throw new Error(OFFLINE);
  });
  if (!res.ok || !res.body) throw new Error(`The download answered ${res.status}.`);
  mkdirSync(dirname(dest), { recursive: true });
  const out = createWriteStream(dest);
  const hash = createHash("sha256");
  let got = 0;
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (got > file.size) throw new Error("The download is bigger than the feed says.");
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      onProgress(got / file.size);
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    if (got !== file.size) throw new Error("The download stopped early.");
    if (hash.digest("hex") !== file.sha256) throw new Error("The download doesn't match the feed's SHA-256.");
  } catch (e) {
    // Wait for the file to close (it may still be opening) before removing it.
    out.destroy();
    await finished(out).catch(() => {});
    rmSync(dest, { force: true });
    throw e;
  }
  return dest;
}

const plist = (app, key) => execFileSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", join(app, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
// The team that signed an app (codesign -dv prints its details on stderr), or null.
export const teamOfApp = (app) => teamOf(spawnSync("/usr/bin/codesign", ["-dv", app], { encoding: "utf8" }).stderr);

export function canWrite(dir) {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// Unzip the download beside the app and check what came out. Returns the staged .app's path.
export function stage({ zip, bundle, version }) {
  const dir = stageOf(bundle);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("/usr/bin/ditto", ["-x", "-k", zip, join(dir, "new")]);
  const apps = readdirSync(join(dir, "new")).filter((n) => n.endsWith(".app"));
  if (apps.length !== 1) throw new Error("The download doesn't hold one app.");
  const staged = join(dir, "new", apps[0]);
  if (plist(staged, "CFBundleIdentifier") !== plist(bundle, "CFBundleIdentifier")) throw new Error("The download is a different app.");
  if (plist(staged, "CFBundleShortVersionString") !== version) throw new Error(`The download isn't version ${version}.`);
  // A signed app only takes an update signed by the same team, with a signature that checks out.
  const team = teamOfApp(bundle);
  if (team) {
    try {
      execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", staged], { stdio: "ignore" });
    } catch {
      throw new Error("The download's signature doesn't check out.");
    }
    if (teamOfApp(staged) !== team) throw new Error("The download is signed by someone else.");
  }
  // Our own download carries no quarantine flag, but a copied-in zip might.
  try {
    execFileSync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", staged], { stdio: "ignore" });
  } catch {}
  return staged;
}

// Put the staged app where this one is: two renames on the same disk, put back if the second fails.
// Runs while quitting (synchronously), so the running app never sees its own files change.
export function swapIn({ bundle, staged }) {
  if (!existsSync(staged)) throw new Error("The update is gone.");
  const dir = stageOf(bundle);
  const old = join(dir, `old-${basename(bundle)}`);
  rmSync(old, { recursive: true, force: true });
  renameSync(bundle, old);
  try {
    renameSync(staged, bundle);
  } catch (e) {
    renameSync(old, bundle);
    throw e;
  }
  // The old copy goes in the background, so quitting stays quick.
  spawn("/bin/rm", ["-rf", dir], { detached: true, stdio: "ignore" }).unref();
}
