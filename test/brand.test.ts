import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME, DEFAULT_APP_NAME, OWNER_FALLBACK, cleanName, fill, fillAll, ownerLabel, slug } from "../lib/brand.ts";
import { resolveConfig } from "../lib/config.ts";
import { DEMO_OWNER, DEMO_PERSONA } from "../lib/persona.ts";
import file from "#config";
// @ts-expect-error plain JS module (the angel command)
import { APP_NAME as CLI_APP_NAME } from "../cli/sterling.mjs";
// @ts-expect-error plain JS module (create-angel-mail)
import { APP_NAME as CREATE_APP_NAME } from "../packages/create-angel-mail/index.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("the product is Angel Mail, read from angel.config.ts in one place (N.1a)", () => {
  assert.equal(DEFAULT_APP_NAME, "Angel Mail");
  assert.equal(APP_NAME, "Angel Mail");
  assert.equal(resolveConfig(file, { DEMO_MODE: "1" }).config.app.name, APP_NAME);
  assert.equal(cleanName("  Foo   Mail ", 60), "Foo Mail");
  assert.equal(cleanName("", 60), null);
  assert.equal(cleanName("x".repeat(61), 60), null);
  assert.equal(slug("Angel Mail"), "angel-mail");
  assert.equal(slug("!!"), "mail");
});

test("the settings file is angel.config.ts; a copy with only sterling.config.ts still builds (N.1c)", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, "angel-mail");
  assert.deepEqual(pkg.imports, { "#config": "./angel.config.ts" });
  assert.ok(read("lib/config-module.d.ts").includes(`declare module "#config"`));
  for (const f of ["lib/brand.ts", "lib/config.ts", "lib/setupserver.ts"]) assert.ok(read(f).includes(`import file from "#config";`), f);
  const next = read("next.config.ts");
  assert.ok(next.includes(`!here("angel.config.ts") && here("sterling.config.ts") ? "./sterling.config.ts" : "./angel.config.ts"`));
  assert.ok(next.includes(`"#config": CONFIG_FILE`));
});

test("the owner's name: config as written, else the Google profile's first name, else 'the owner' (F.2)", () => {
  assert.equal(ownerLabel(null, "Alex Morgan"), "Alex");
  assert.equal(ownerLabel(undefined, "  Alex  "), "Alex");
  assert.equal(ownerLabel("Alex Morgan", "Sam Lee"), "Alex Morgan");
  assert.equal(ownerLabel("  ", "Alex Morgan"), "Alex");
  assert.equal(ownerLabel(null, ""), OWNER_FALLBACK);
  assert.equal(ownerLabel(null, "alex@example.com"), OWNER_FALLBACK);
});

test("fill: markers become the names; every string in a schema too", () => {
  const n = { owner: "the owner", app: "Angel Mail" };
  assert.equal(fill("{Owner} sent it from {app}; tell {owner}.", n), "The owner sent it from Angel Mail; tell the owner.");
  assert.equal(fill("{owner}'s queue", { owner: "Alex", app: "X" }), "Alex's queue");
  assert.equal(fill("{nope} stays", n), "{nope} stays");
  const schema = { type: "object", properties: { ok: { type: "boolean", description: "{owner} said yes" } }, required: ["ok"], n: 2 };
  assert.deepEqual(fillAll(schema, { owner: "Alex", app: "X" }), { type: "object", properties: { ok: { type: "boolean", description: "Alex said yes" } }, required: ["ok"], n: 2 });
});

test("the CLI, the Mac app and the iPhone app show the same name (N.1b)", () => {
  assert.equal(CLI_APP_NAME, DEFAULT_APP_NAME);
  assert.equal(CREATE_APP_NAME, DEFAULT_APP_NAME);
  assert.ok(read("desktop/main.mjs").includes(`const APP_NAME = "${DEFAULT_APP_NAME}";`));
  const pkg = JSON.parse(read("desktop/package.json"));
  assert.equal(pkg.scripts.package, "node release.mjs");
  // desktop/release.mjs names the app; kept: the bundle id and the package name the session lives
  // under. N.1c step 1: both apps claim angelmail:// beside sterlingmail://, which the server still sends.
  const release = read("desktop/release.mjs");
  assert.ok(release.includes(`export const APP_NAME = "${DEFAULT_APP_NAME}";`));
  assert.ok(release.includes(`export const DEFAULT_BUNDLE_ID = "dev.angel.mail";`));
  assert.ok(release.includes(`export const URL_SCHEME = "sterlingmail";`));
  assert.ok(release.includes(`export const URL_SCHEMES = [URL_SCHEME, "angelmail"];`));
  assert.ok(read("desktop/main.mjs").includes(`for (const scheme of ["sterlingmail", "angelmail"]) app.setAsDefaultProtocolClient(scheme);`));
  assert.match(read("app/api/auth/callback/route.ts"), /location: `sterlingmail:\/\/\$\{path\}`/);
  assert.equal(pkg.name, "sterling-mail-desktop");
  // The iPhone bundle id and team come from ios/Local.xcconfig (each builder's own), never project.yml.
  const yml = read("ios/project.yml");
  assert.match(yml, new RegExp(`CFBundleDisplayName: ${DEFAULT_APP_NAME}\\n`));
  assert.doesNotMatch(yml, /PRODUCT_BUNDLE_IDENTIFIER:|DEVELOPMENT_TEAM:|bundleIdPrefix/);
  assert.match(yml, /CFBundleURLSchemes: \[sterlingmail, angelmail\]/);
  assert.match(read("ios/SterlingMail/Info.plist"), /<string>sterlingmail<\/string>\s*<string>angelmail<\/string>/);
  assert.ok(read("ios/SterlingMail/API/AppModel.swift").includes(`urlSchemes: Set<String> = ["sterlingmail", "angelmail"]`));
  assert.match(read("ios/SterlingMail/Info.plist"), new RegExp(`<key>CFBundleDisplayName</key>\\s*<string>${DEFAULT_APP_NAME}</string>`));
  assert.ok(read("ios/SterlingMail/Support/Support.swift").includes(`?? "${DEFAULT_APP_NAME}"`));
});

// Code (not comments) that shows text to the owner or to agents never writes the old product name
// or a real owner's name: both come from lib/brand.ts and lib/owner.ts. The demo mailbox (lib/demo.ts,
// its persona in lib/persona.ts) is held to the same rule, in comments too (roadmap M3.1).
test("no hard-coded 'Sterling Mail' or owner name in what the product says, the demo persona included", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(join(root, dir))) {
      const p = join(dir, f);
      if (statSync(join(root, p)).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(f)) files.push(p);
    }
  };
  for (const d of ["app", "components", "lib"]) walk(d);
  files.push("cli/sterling.mjs", "cli/worker.mjs", "desktop/main.mjs", "desktop/agents.mjs", "packages/create-angel-mail/index.mjs");
  const demo = new Set(["lib/demo.ts", "lib/persona.ts"]);
  const found: string[] = [];
  for (const p of files) {
    read(p)
      .split("\n")
      .forEach((line, i) => {
        const code = line.trim();
        if (!demo.has(p) && /^(\/\/|\*|\/\*)/.test(code)) return;
        const text = demo.has(p) ? code : code.replace(/\s\/\/ .*$/, "");
        if (/Sterling Mail|SterlingAI|sterlingai|\bAllen\b|\bBrouwer\b/.test(text)) found.push(`${p}:${i + 1}: ${code.slice(0, 120)}`);
      });
  }
  assert.deepEqual(found, []);
  // Outside the demo, product code doesn't write the persona either: it is demo data, not a default.
  const persona = files.filter((p) => !demo.has(p) && read(p).includes(DEMO_PERSONA.name));
  assert.deepEqual(persona, []);
});

// The demo persona and everyone in the demo mailbox are on reserved example domains (RFC 2606, plus
// .test / .invalid / .localhost), so a screenshot of the demo never shows a real address.
test("the demo persona is made up and every demo address is on a reserved domain (M3.1)", () => {
  const reserved = (d: string) => /(^|\.)(example|test|invalid|localhost)$/.test(d) || /^(.*\.)?example\.(com|net|org)$/.test(d);
  assert.ok(reserved(DEMO_PERSONA.email.split("@")[1]));
  assert.equal(DEMO_OWNER, DEMO_PERSONA.email);
  assert.ok(new URL(DEMO_PERSONA.site).hostname === "example.com");
  for (const v of Object.values(DEMO_PERSONA)) assert.doesNotMatch(v, /Sterling|\bAllen\b|\bBrouwer\b/);
  const src = read("lib/demo.ts");
  const domains = [...src.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]+)/g)].map((m) => m[1].toLowerCase());
  assert.ok(domains.length > 10);
  // demo-invite-1@google.com is a calendar UID, not an address.
  assert.deepEqual([...new Set(domains.filter((d) => !reserved(d) && d !== "google.com"))], []);
  // zoom.us: the invitation's video link, so the invite card can show "Join Zoom" (a made-up meeting id).
  const hosts = [...src.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1].toLowerCase());
  assert.deepEqual([...new Set(hosts.filter((h) => !reserved(h) && h !== "zoom.us"))], []);
});

test("no competitor is named anywhere in the repository (AGENTS.md rule 1, 2026-12-03)", async () => {
  const { execFileSync } = await import("node:child_process");
  // Spelled as a pattern so this file doesn't name it either.
  const name = /s[u]per[ -]?h[u]man/i;
  let files: string[];
  try {
    files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  } catch {
    return; // no git checkout (a sandbox copy): the export check still guards the public tree
  }
  const found: string[] = [];
  for (const f of files) {
    if (/\.(png|jpe?g|gif|webp|ico|icns|pdf|zip|woff2?|ttf|otf|mp4|mov)$/i.test(f)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    if (name.test(f) || name.test(text)) found.push(f);
  }
  assert.deepEqual(found, []);
});
