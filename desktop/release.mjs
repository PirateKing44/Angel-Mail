// Builds the Mac app (`npm run package`): the .app with @electron/packager, then a .dmg (with an
// Applications shortcut) and a .zip beside it. Signs and notarizes when the Apple settings are in env,
// otherwise builds unsigned and says so. Used by hand and by .github/workflows/desktop-release.yml;
// desktop/README.md lists every setting. `releasePlan` is pure and tested in test/desktop.test.ts.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The product's name (lib/brand.ts DEFAULT_APP_NAME; test/brand.test.ts keeps them the same).
export const APP_NAME = "Angel Mail";
// The App Store record's id, shared with the iPhone app (2026-11-09; docs/RENAME-INTERNAL.md).
// Builds before then used dev.sterlingai.mail. A fork sets SM_BUNDLE_ID.
export const DEFAULT_BUNDLE_ID = "dev.angel.mail";
// The server hands sign-in back through sterlingmail:// (URL_SCHEME); the app claims angelmail:// too
// (N.1c step 1), so builds already installed answer when the server switches.
export const URL_SCHEME = "sterlingmail";
export const URL_SCHEMES = [URL_SCHEME, "angelmail"];
// Email links (roadmap UI.12): declaring mailto lists the app in Mail → Settings → Default email
// reader, and Settings → Inbox → Email links can make it the default (main.mjs `mail:*`).
export const MAIL_SCHEMES = ["mailto"];

const ARCHES = ["arm64", "x64", "universal"];

// What this build will be, from env alone. Notes say what was left out, for the log and the release.
export function releasePlan(env, { hostArch = "arm64", home = "/", version = "0.0.0" } = {}) {
  const v = (k) => String(env[k] || "").trim();
  const notes = [];
  const arch = v("SM_ARCH") || hostArch;
  if (!ARCHES.includes(arch)) throw new Error(`SM_ARCH must be one of ${ARCHES.join(", ")} (got ${arch})`);
  const identity = v("MAC_SIGN_IDENTITY");
  let notarize = null;
  if (v("APPLE_API_KEY") && v("APPLE_API_KEY_ID") && v("APPLE_API_ISSUER")) {
    notarize = { appleApiKey: v("APPLE_API_KEY"), appleApiKeyId: v("APPLE_API_KEY_ID"), appleApiIssuer: v("APPLE_API_ISSUER") };
  } else if (v("APPLE_ID") && v("APPLE_APP_PASSWORD") && v("APPLE_TEAM_ID")) {
    notarize = { appleId: v("APPLE_ID"), appleIdPassword: v("APPLE_APP_PASSWORD"), teamId: v("APPLE_TEAM_ID") };
  }
  if (!identity) {
    notes.push("Unsigned: no MAC_SIGN_IDENTITY (a Developer ID Application certificate). macOS will refuse to open it until you right-click → Open, or allow it in System Settings → Privacy & Security.");
    if (notarize) notes.push("Not notarized: notarizing needs a signed app.");
    notarize = null;
  } else if (!notarize) {
    notes.push("Signed but not notarized: set APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER, or APPLE_ID, APPLE_APP_PASSWORD and APPLE_TEAM_ID.");
  }
  return {
    name: APP_NAME,
    version: v("SM_VERSION").replace(/^desktop-v|^v/, "") || version,
    arch,
    out: resolve(v("SM_BUILD_DIR") || join(home, "SterlingMail", "build")),
    bundleId: v("SM_BUNDLE_ID") || DEFAULT_BUNDLE_ID,
    // A server address baked into this build (url.txt in the app); none means the first-run window asks.
    url: v("SM_URL"),
    // Where Check for Updates… looks (update-url.txt in the app); none: a local update-url.txt, if any.
    updateUrl: v("SM_UPDATE_URL"),
    identity: identity || null,
    notarize,
    notes,
  };
}

// The same credentials for notarytool, which notarizes the .dmg (@electron/packager does the .app).
export function notarytoolArgs(n) {
  if (n.appleApiKey) return ["--key", n.appleApiKey, "--key-id", n.appleApiKeyId, "--issuer", n.appleApiIssuer];
  return ["--apple-id", n.appleId, "--password", n.appleIdPassword, "--team-id", n.teamId];
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });

// Builds the app from env and returns what it made; publish.mjs calls it too.
export async function build(env = process.env) {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
  const plan = releasePlan(env, { hostArch: process.arch, home: homedir(), version: pkg.version });
  for (const n of plan.notes) console.warn(`! ${n}`);
  if (process.platform !== "darwin") throw new Error("The Mac app builds on macOS only (hdiutil, codesign).");

  // One recipe for Draft for me: the CLI's, copied in (main.mjs imports ./claude-code.mjs).
  copyFileSync(join(here, "..", "cli", "claude-code.mjs"), join(here, "claude-code.mjs"));
  const { packager } = await import("@electron/packager");
  mkdirSync(plan.out, { recursive: true });
  const [appDir] = await packager({
    dir: here,
    name: plan.name,
    platform: "darwin",
    arch: plan.arch,
    out: plan.out,
    overwrite: true,
    prune: true,
    icon: join(here, "icon.icns"),
    appVersion: plan.version,
    buildVersion: plan.version,
    appBundleId: plan.bundleId,
    appCategoryType: "public.app-category.productivity",
    protocols: [
      { name: plan.name, schemes: URL_SCHEMES },
      { name: "Email address", schemes: MAIL_SCHEMES },
    ],
    // Build tooling and examples stay out of the app, and so does a local url.txt: a build is pinned to
    // one server only through SM_URL, so a public build never carries someone's own address. The
    // update feed's address goes in (update-url.txt, or SM_UPDATE_URL in its place).
    ignore: [/^\/out(\/|$)/, /^\/release\.mjs$/, /^\/publish\.mjs$/, /^\/README\.md$/, /^\/url\.example\.txt$/, /^\/url\.txt$/, /^\/sign-with-xcode\.sh$/],
    afterCopy: [
      ({ buildPath }) => {
        if (plan.url) writeFileSync(join(buildPath, "url.txt"), plan.url + "\n");
        if (plan.updateUrl) writeFileSync(join(buildPath, "update-url.txt"), plan.updateUrl + "\n");
      },
    ],
    osxSign: plan.identity ? { identity: plan.identity } : undefined,
    osxNotarize: plan.notarize || undefined,
  });
  const app = join(appDir, `${plan.name}.app`);
  const stem = `${plan.name.replace(/\s+/g, "-")}-${plan.version}-${plan.arch}`;

  // .dmg: the app and a shortcut to /Applications to drag it onto.
  const stage = mkdtempSync(join(tmpdir(), "dmg-"));
  run("ditto", [app, join(stage, basename(app))]);
  symlinkSync("/Applications", join(stage, "Applications"));
  const dmg = join(plan.out, `${stem}.dmg`);
  rmSync(dmg, { force: true });
  run("hdiutil", ["create", "-volname", plan.name, "-srcfolder", stage, "-ov", "-format", "UDZO", dmg]);
  rmSync(stage, { recursive: true, force: true });
  if (plan.identity) run("codesign", ["--sign", plan.identity, "--timestamp", dmg]);
  if (plan.notarize) {
    run("xcrun", ["notarytool", "submit", dmg, "--wait", ...notarytoolArgs(plan.notarize)]);
    run("xcrun", ["stapler", "staple", dmg]);
  }

  // .zip of the (stapled) app: what Check for Updates… downloads (update.mjs, publish.mjs).
  const zip = join(plan.out, `${stem}.zip`);
  rmSync(zip, { force: true });
  run("ditto", ["-c", "-k", "--keepParent", app, zip]);

  const state = plan.notarize ? "signed and notarized" : plan.identity ? "signed, not notarized" : "unsigned";
  const updatesFrom = plan.updateUrl || (existsSync(join(here, "update-url.txt")) ? readFileSync(join(here, "update-url.txt"), "utf8").trim() : "");
  if (!updatesFrom) plan.notes.push("No update address (SM_UPDATE_URL or desktop/update-url.txt): Check for Updates… will say this build can't update itself. publish.mjs sets one.");
  const summary = [`${plan.name} ${plan.version} (${plan.arch}, ${state})`, `- ${dmg}`, `- ${zip}`, ...plan.notes.map((n) => `- ${n}`)].join("\n");
  console.log(`\n${summary}`);
  // The workflow's release text.
  writeFileSync(join(plan.out, "release-notes.md"), [`${plan.name} ${plan.version} for Mac (${plan.arch}), ${state}.`, ...plan.notes].join("\n\n") + "\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### ${summary}\n`);
  return { plan, app, dmg, zip };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  build().catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
}
