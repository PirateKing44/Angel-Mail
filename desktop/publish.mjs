// Publishes a new Mac app for Check for Updates… (roadmap DIST.2): `npm run publish-update` builds the
// app with release.mjs (the update address baked in), signs and notarizes it, uploads its .zip (what
// installed copies download) and its .dmg (what new people download), and then rewrites the update
// feed, so every installed copy that checks finds it. desktop/README.md "Updates" has the setup.
//
//   npm run publish-update -- [--notes "What changed"] [--to <folder>] [--unsigned] [--any-branch]
//
// Where it goes: the public Vercel Blob store behind angelmail.io/download (BLOB_READ_WRITE_TOKEN),
// feed `mac/latest.json`; or with --to a folder that you serve yourself at SM_UPDATE_URL (the feed is
// latest.json in it).
//
// Signing (signingOf): MAC_SIGN_IDENTITY signs in release.mjs; else, with the App Store Connect key
// in env (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER) and a team (DEVELOPMENT_TEAM or
// ios/Local.xcconfig), sign-with-xcode.sh signs with the team's cloud-managed Developer ID and
// notarizes; else unsigned, which the Blob store only takes with --unsigned.
//
// It refuses a version that isn't newer than the published one (the same version only adds another
// arch), a build signed by another team than the published one (installed copies would refuse it),
// and a checkout that doesn't contain origin/main (so an update never takes away what's merged).
// The pure parts are tested in test/desktop-update.test.ts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compareVersions, nextPatch, parseVersion, pickFeed, safeUrl, teamOfApp } from "./update.mjs";

export const FEED_PATH = "mac/latest.json";
// The newest .dmg under a name that never changes, so angelmail.io/download can point at it once.
export const LATEST_DMG = "mac/Angel-Mail.dmg";

// How this run signs: "identity" (release.mjs), "xcode" (sign-with-xcode.sh) or "none".
export function signingOf(env, xcconfigText = "") {
  const v = (k) => String(env[k] || "").trim();
  if (v("MAC_SIGN_IDENTITY")) return { how: "identity" };
  const team = v("DEVELOPMENT_TEAM") || (/^DEVELOPMENT_TEAM\s*=\s*(\S+)/m.exec(String(xcconfigText)) || [])[1] || "";
  if (team && v("APPLE_API_KEY") && v("APPLE_API_KEY_ID") && v("APPLE_API_ISSUER")) return { how: "xcode", team };
  return { how: "none" };
}

// May this build go out over what's published? null when yes, else the reason.
export function publishProblem(published, { version, arch, team = null, unsignedOk = true }) {
  if (!parseVersion(version)) return `${version} isn't a version (x.y.z).`;
  if (!team && !unsignedOk) return "This build is unsigned, and copies installed from angelmail.io are signed: they would refuse it. Set the signing settings (desktop/README.md \"Updates\"), or pass --unsigned.";
  if (!published || !parseVersion(published.version)) return null;
  if (published.team && team !== published.team) return `The published build is signed by team ${published.team}, this one ${team ? `by ${team}` : "not at all"}. Installed copies only take an update from the same team.`;
  const c = compareVersions(version, published.version);
  if (c > 0) return null;
  if (c === 0 && !published.files?.[arch]) return null;
  return `${published.version} is already out${c === 0 ? ` for ${arch}` : ""}. Set "version" in desktop/package.json (or SM_VERSION) to ${nextPatch(version, published.version)} or higher.`;
}

// The feed after this build: a newer version starts over with this file; the same version adds it.
export function mergeFeed(published, { version, arch, file, notes = "", commit = "", team = null, at }) {
  const same = published && parseVersion(published.version) && compareVersions(version, published.version) === 0;
  return {
    version,
    notes: notes || (same ? published.notes || "" : ""),
    commit: commit || (same ? published.commit || "" : ""),
    published: at,
    ...(team ? { team } : {}),
    files: { ...(same ? published.files : {}), [arch]: file },
  };
}

function sha256(path) {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(path).on("data", (c) => h.update(c)).on("end", () => ok(h.digest("hex"))).on("error", fail);
  });
}

async function readPublished(feedUrl) {
  const res = await fetch(`${feedUrl}?t=${Date.now()}`, { cache: "no-store" }).catch(() => null);
  if (!res || res.status === 404) return null;
  if (!res.ok) throw new Error(`The feed at ${feedUrl} answered ${res.status}.`);
  return res.json();
}

// The two places a build can go. Both upload the files first and the feed last.
function folderTarget(dir) {
  return {
    blob: false,
    async feedUrl(given) {
      if (!given) throw new Error("--to needs SM_UPDATE_URL (or desktop/update-url.txt): the address that folder is served at, ending in latest.json.");
      return given;
    },
    readPublished: async () => (existsSync(join(dir, "latest.json")) ? JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) : null),
    async putFile(path) {
      mkdirSync(dir, { recursive: true });
      copyFileSync(path, join(dir, basename(path)));
      return basename(path); // relative to the feed
    },
    putLatestDmg: async () => null,
    putFeed: async (feed) => writeFileSync(join(dir, "latest.json"), JSON.stringify(feed, null, 2) + "\n"),
  };
}

async function blobTarget(token) {
  const { head, put } = await import("@vercel/blob");
  const prefix = dirname(FEED_PATH);
  const putFeed = async (feed) =>
    (await put(FEED_PATH, JSON.stringify(feed, null, 2) + "\n", { access: "public", token, addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 })).url;
  const upload = async (path, name, maxAge) =>
    (
      await put(name, createReadStream(path), {
        access: "public",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: path.endsWith(".dmg") ? "application/x-apple-diskimage" : "application/zip",
        multipart: true,
        ...(maxAge ? { cacheControlMaxAge: maxAge } : {}),
      })
    ).url;
  let url = null;
  return {
    blob: true,
    async feedUrl(given) {
      url = await head(FEED_PATH, { token }).then((b) => b.url).catch(() => null);
      // The first publish to a store: an empty feed, so its address is known before the build.
      if (!url) url = await putFeed({ version: "0.0.0", files: {} });
      if (given && given !== url) throw new Error(`This build would check ${given}, but the store's feed is ${url}. Fix SM_UPDATE_URL or desktop/update-url.txt.`);
      return url;
    },
    readPublished: () => readPublished(url),
    putFile: (path) => upload(path, `${prefix}/${basename(path)}`),
    putLatestDmg: (path) => upload(path, LATEST_DMG, 60),
    putFeed,
  };
}

// The built app, signed and notarized through Xcode, zipped for the feed. Returns { app, dmg, zip, done }:
// the signed app stays in a temporary folder until done() (its team is read from it).
function signWithXcode(built, { team, version, arch, out }) {
  const dir = mkdtempSync(join(tmpdir(), "angel-mail-signed-"));
  const script = join(dirname(fileURLToPath(import.meta.url)), "sign-with-xcode.sh");
  execFileSync(script, [built.app, dir], { stdio: "inherit", env: { ...process.env, DEVELOPMENT_TEAM: team } });
  const app = join(dir, basename(built.app));
  const stem = `${basename(built.app, ".app").replace(/\s+/g, "-")}-${version}`;
  const dmg = join(out, `${stem}.dmg`);
  const zip = join(out, `${stem}-${arch}.zip`);
  copyFileSync(join(dir, `${stem}.dmg`), dmg);
  rmSync(zip, { force: true });
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);
  return { app, dmg, zip, done: () => rmSync(dir, { recursive: true, force: true }) };
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const { values: opt } = parseArgs({
    options: { notes: { type: "string", default: "" }, to: { type: "string" }, unsigned: { type: "boolean", default: false }, "any-branch": { type: "boolean", default: false } },
  });
  const git = (...a) => execFileSync("git", ["-C", here, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  if (!opt["any-branch"]) {
    try {
      git("merge-base", "--is-ancestor", "origin/main", "HEAD");
    } catch {
      throw new Error("This checkout doesn't contain origin/main (git fetch, then merge it in). Publishing it would take merged work away from every Mac that updates. --any-branch publishes anyway.");
    }
  }
  const commit = git("rev-parse", "--short", "HEAD");
  const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
  const version = String(process.env.SM_VERSION || pkg.version).replace(/^desktop-v|^v/, "");
  // One build for every Mac, as the download is.
  const arch = process.env.SM_ARCH || "universal";
  const xcconfig = join(here, "..", "ios", "Local.xcconfig");
  const signing = signingOf(process.env, existsSync(xcconfig) ? readFileSync(xcconfig, "utf8") : "");

  const token = String(process.env.BLOB_READ_WRITE_TOKEN || "").trim();
  if (!opt.to && !token) throw new Error("Set BLOB_READ_WRITE_TOKEN (the public download store), or give --to <folder>.");
  const target = opt.to ? folderTarget(resolve(opt.to)) : await blobTarget(token);
  const urlFile = join(here, "update-url.txt");
  const given = pickFeed({ env: process.env, fileText: existsSync(urlFile) ? readFileSync(urlFile, "utf8") : "" });
  if (given.error) throw new Error(given.error);
  const feedUrl = await target.feedUrl(given.url);
  if (!safeUrl(feedUrl)) throw new Error(`The feed address ${feedUrl} isn't https.`);

  const published = await target.readPublished();
  const unsignedOk = opt.unsigned || !target.blob;
  // The version is checked before the build; the signature after it, from the app itself.
  const before = publishProblem(published, { version, arch, team: published?.team || null, unsignedOk: unsignedOk || signing.how !== "none" });
  if (before) throw new Error(before);

  console.log(`Building ${version} (${arch}, signing: ${signing.how}) that checks ${feedUrl}`);
  const { build } = await import("./release.mjs");
  const built = await build({ ...process.env, SM_VERSION: version, SM_ARCH: arch, SM_UPDATE_URL: feedUrl });
  const made = signing.how === "xcode" ? signWithXcode(built, { team: signing.team, version, arch, out: built.plan.out }) : { ...built, done: () => {} };
  const signedTeam = teamOfApp(made.app);
  made.done();
  const after = publishProblem(published, { version, arch, team: signedTeam, unsignedOk });
  if (after) throw new Error(after);

  const file = { url: "", sha256: await sha256(made.zip), size: statSync(made.zip).size };
  console.log(`Uploading ${basename(made.zip)} (${(file.size / 1e6).toFixed(0)} MB)`);
  file.url = await target.putFile(made.zip);
  let dmgUrl = null;
  if (arch === "universal" && signedTeam) {
    console.log(`Uploading ${basename(made.dmg)}`);
    await target.putFile(made.dmg);
    dmgUrl = await target.putLatestDmg(made.dmg);
  }
  const feed = mergeFeed(published, { version, arch, file, notes: opt.notes, commit, team: signedTeam, at: new Date().toISOString() });
  await target.putFeed(feed);
  // Plain `npm run package` builds from here on check the same feed.
  if (!existsSync(urlFile)) writeFileSync(urlFile, feedUrl + "\n");
  console.log(`\nPublished ${version} for ${Object.keys(feed.files).join(", ")}${signedTeam ? `, signed by ${signedTeam}` : ", unsigned"}. Angel Mail → Check for Updates… now finds it.\nFeed: ${feedUrl}`);
  if (dmgUrl) console.log(`Newest .dmg: ${dmgUrl} (point the download link here once, and it always gives the newest).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
}
