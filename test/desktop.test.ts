import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain ESM module of the Mac app, no types
import { cleanServer, pickServer, looksLikeServer, hostedServer, HOSTED_SERVER } from "../desktop/server.mjs";
// @ts-expect-error plain ESM module of the Mac app, no types
import { contextMenuItems, MAX_SUGGESTIONS } from "../desktop/contextmenu.mjs";
// @ts-expect-error plain ESM module of the Mac app, no types
import { releasePlan, notarytoolArgs, DEFAULT_BUNDLE_ID } from "../desktop/release.mjs";

test("server address: https by default, http only for this Mac, origin only", () => {
  assert.deepEqual(cleanServer("mail.example.com"), { ok: true, origin: "https://mail.example.com" });
  assert.deepEqual(cleanServer("  https://mail.example.com/inbox?x=1 "), { ok: true, origin: "https://mail.example.com" });
  assert.deepEqual(cleanServer("localhost:3400"), { ok: true, origin: "http://localhost:3400" });
  assert.deepEqual(cleanServer("http://127.0.0.1:3410"), { ok: true, origin: "http://127.0.0.1:3410" });
  assert.equal(cleanServer("http://mail.example.com").ok, false);
  assert.equal(cleanServer("https://me:pw@mail.example.com").ok, false);
  assert.equal(cleanServer("ftp://mail.example.com").ok, false);
  assert.equal(cleanServer("").ok, false);
  assert.equal(cleanServer("https://exa mple").ok, false);
});

test("which server: SM_URL, then url.txt, then the saved one, then dev, else ask", () => {
  const saved = { url: "https://saved.example.com" };
  assert.deepEqual(pickServer({ env: { SM_URL: "https://env.example.com" }, fileUrl: "https://file.example.com\n", saved, packaged: true }), { url: "https://env.example.com", pinned: true, from: "SM_URL" });
  assert.deepEqual(pickServer({ env: {}, fileUrl: "https://file.example.com\n", saved, packaged: true }), { url: "https://file.example.com", pinned: true, from: "url.txt" });
  assert.deepEqual(pickServer({ env: {}, fileUrl: "", saved, packaged: true }), { url: "https://saved.example.com", pinned: false, from: "saved" });
  assert.deepEqual(pickServer({ env: {}, fileUrl: "", saved: null, packaged: false }), { url: "http://localhost:3400", pinned: false, from: "dev" });
  // A packaged build with nothing set has no default server: the first-run window asks.
  assert.equal(pickServer({ env: {}, fileUrl: "", saved: null, packaged: true }), null);
  assert.equal(pickServer({ env: {}, fileUrl: "  ", saved: { url: "http://evil.example.com" }, packaged: true }), null);
});

test("the first-run window offers the hosted service unless a build turns it off", () => {
  assert.equal(HOSTED_SERVER, "https://app.angelmail.io");
  assert.equal(hostedServer({}), HOSTED_SERVER);
  assert.equal(hostedServer({ SM_HOSTED_URL: "mail.example.com" }), "https://mail.example.com");
  assert.equal(hostedServer({ SM_HOSTED_URL: "OFF" }), null);
  // A malformed setting falls back to ours rather than offering nothing.
  assert.equal(hostedServer({ SM_HOSTED_URL: "http://mail.example.com" }), HOSTED_SERVER);
});

test("a packaged build never carries a local url.txt", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../desktop/release.mjs", import.meta.url), "utf8");
  assert.match(src, /\/\^\\\/url\\\.txt\$\//);
});

test("only an answer shaped like /api/health counts as a server", () => {
  assert.equal(looksLikeServer({ ok: false, version: "0.1.0", demo: false }), true);
  assert.equal(looksLikeServer({ ok: true }), false);
  assert.equal(looksLikeServer("<html>"), false);
  assert.equal(looksLikeServer(null), false);
});

test("release plan: unsigned without Apple settings, and says so", () => {
  const p = releasePlan({}, { hostArch: "arm64", home: "/Users/x", version: "0.1.0" });
  assert.equal(p.identity, null);
  assert.equal(p.notarize, null);
  assert.equal(p.arch, "arm64");
  assert.equal(p.version, "0.1.0");
  assert.equal(p.out, "/Users/x/SterlingMail/build");
  assert.equal(p.bundleId, DEFAULT_BUNDLE_ID);
  assert.equal(p.url, "");
  assert.match(p.notes[0], /^Unsigned/);
});

test("release plan: signs with an identity, notarizes with an API key or an Apple ID", () => {
  const key = { MAC_SIGN_IDENTITY: "Developer ID Application: Example (ABCDE12345)", APPLE_API_KEY: "/tmp/k.p8", APPLE_API_KEY_ID: "K1", APPLE_API_ISSUER: "iss" };
  const p = releasePlan({ ...key, SM_ARCH: "universal", SM_VERSION: "desktop-v0.2.0", SM_BUILD_DIR: "/tmp/out" });
  assert.deepEqual(p.notarize, { appleApiKey: "/tmp/k.p8", appleApiKeyId: "K1", appleApiIssuer: "iss" });
  assert.deepEqual([p.arch, p.version, p.out, p.notes], ["universal", "0.2.0", "/tmp/out", []]);
  assert.deepEqual(notarytoolArgs(p.notarize), ["--key", "/tmp/k.p8", "--key-id", "K1", "--issuer", "iss"]);
  const id = releasePlan({ MAC_SIGN_IDENTITY: "X", APPLE_ID: "a@example.com", APPLE_APP_PASSWORD: "pw", APPLE_TEAM_ID: "T" });
  assert.deepEqual(notarytoolArgs(id.notarize), ["--apple-id", "a@example.com", "--password", "pw", "--team-id", "T"]);
  // Half the settings: signed, not notarized; notarizing without signing is refused.
  assert.match(releasePlan({ MAC_SIGN_IDENTITY: "X", APPLE_ID: "a@example.com" }).notes[0], /^Signed but not notarized/);
  const unsigned = releasePlan({ APPLE_ID: "a@example.com", APPLE_APP_PASSWORD: "pw", APPLE_TEAM_ID: "T" });
  assert.equal(unsigned.notarize, null);
  assert.match(unsigned.notes.join(" "), /notarizing needs a signed app/);
  assert.throws(() => releasePlan({ SM_ARCH: "ia32" }), /SM_ARCH/);
});

type Item = { label?: string; role?: string; type?: string; action?: string; word?: string; url?: string; enabled?: boolean };
const labels = (items: Item[]) => items.map((i) => i.label ?? i.role ?? i.type);

test("right-click on a misspelled word: the fixes first, then Add to Dictionary, then editing", () => {
  const items: Item[] = contextMenuItems({
    isEditable: true,
    misspelledWord: "recieve",
    dictionarySuggestions: ["receive", "relieve", "receive"],
    selectionText: "",
    editFlags: { canUndo: true, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true },
  });
  assert.deepEqual(labels(items).slice(0, 4), ["receive", "relieve", "Add to Dictionary", "separator"]);
  assert.deepEqual(items[0], { label: "receive", action: "replace", word: "receive" });
  assert.deepEqual(items[2], { label: "Add to Dictionary", action: "learn", word: "recieve" });
  assert.ok(labels(items).includes("paste"));
  assert.equal(items.find((i) => i.role === "redo")?.enabled, false);
  assert.equal(items.find((i) => i.role === "cut")?.enabled, false);
});

test("right-click: no guesses says so, at most a handful of guesses, none outside a text field", () => {
  const none: Item[] = contextMenuItems({ isEditable: true, misspelledWord: "zzxqw", dictionarySuggestions: [] });
  assert.deepEqual(none[0], { label: "No suggestions", enabled: false });
  const many: Item[] = contextMenuItems({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["a", "b", "c", "d", "e", "f", "g", "h"] });
  assert.equal(many.filter((i) => i.action === "replace").length, MAX_SUGGESTIONS);
  const page: Item[] = contextMenuItems({ isEditable: false, misspelledWord: "teh", dictionarySuggestions: ["the"] });
  assert.equal(page.some((i) => i.action === "replace"), false);
});

test("right-click: links, a selection to copy and look up, and nothing at all on blank page", () => {
  const link: Item[] = contextMenuItems({ linkURL: "https://example.com/a?b=1" });
  assert.deepEqual(link, [{ label: "Copy Link", action: "copyLink", url: "https://example.com/a?b=1" }]);
  const mail: Item[] = contextMenuItems({ linkURL: "mailto:alex%40example.com?subject=Hi" });
  assert.deepEqual(mail, [{ label: "Copy Email Address", action: "copyLink", url: "alex@example.com" }]);
  assert.deepEqual(contextMenuItems({ linkURL: "javascript:alert(1)" }), []);
  const sel: Item[] = contextMenuItems({ selectionText: " invoice " });
  assert.deepEqual(labels(sel), ["copy", "separator", "Look Up “invoice”"]);
  assert.deepEqual(labels(contextMenuItems({ selectionText: "invoice" }, { mac: false })), ["copy"]);
  assert.deepEqual(contextMenuItems({}), []);
});

// SEC.2: links from an email to another app ask first; a sign-in the app didn't start is shown first.
// @ts-expect-error plain ESM module of the Mac app, no types
const links = await import("../desktop/links.mjs");

test("Mac app: web, mail and phone links open; other apps' links ask; code and local files never", () => {
  for (const u of ["https://example.com/x", "http://example.com", "mailto:a@b.c", "tel:+15551234567"]) assert.equal(links.outsideLink(u).kind, "open", u);
  for (const u of ["zoommtg://zoom.us/join?confno=1", "slack://open", "msteams:/l/meetup-join/x", "x-apple.systempreferences:com.apple"]) assert.equal(links.outsideLink(u).kind, "ask", u);
  for (const u of ["javascript:alert(1)", "file:///etc/hosts", "data:text/html,x", "vbscript:x", "not a url"]) assert.equal(links.outsideLink(u).kind, "never", u);
});

test("Mac app: a sign-in is expected for 15 minutes after the app opened one", () => {
  const now = 1_800_000_000_000;
  assert.equal(links.expectingSignIn(now - 60_000, now), true);
  assert.equal(links.expectingSignIn(now - links.SIGN_IN_WAIT_MS - 1, now), false);
  assert.equal(links.expectingSignIn(null, now), false);
  const token = ["e30", Buffer.from(JSON.stringify({ email: "alex@example.com", purpose: "handoff" })).toString("base64url"), "sig"].join(".");
  assert.equal(links.handoffEmail(token), "alex@example.com");
  assert.equal(links.handoffEmail("garbage"), "");
});

test("Mac app window: links and controls in the draggable folder panel and top bar still take clicks", async () => {
  // .sidebar and .topbar are -webkit-app-region: drag in the Mac app; anything clickable inside them
  // must be no-drag, or a click only moves the window ("Add account" is a link and did nothing).
  const { readFile } = await import("node:fs/promises");
  const css = (await readFile(new URL("../app/globals.css", import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.replace(/\s+/g, " ").trim(), body }));
  const dragged = rules.filter((r) => /app-region:\s*drag/.test(r.body)).flatMap((r) => r.sel.split(",").map((s) => s.trim()));
  assert.ok(dragged.includes(".desktop-app .sidebar") && dragged.includes(".desktop-app .topbar"));
  const free = rules.filter((r) => /app-region:\s*no-drag/.test(r.body)).map((r) => r.sel);
  const rule = free.find((s) => s.includes(".desktop-app :is(.sidebar, .topbar)"));
  assert.ok(rule, "a no-drag rule for the controls inside the folder panel and top bar");
  for (const el of ["a", "button", "input", "select", "textarea", "label", '[role="button"]']) assert.match(rule, new RegExp(`[(,] ?${el.replace(/[[\]]/g, "\\$&")}[,)]`), el);
});
