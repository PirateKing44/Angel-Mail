import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { CompactEncrypt } from "jose";
import {
  decrypt,
  encrypt,
  isSealed,
  keyIdOf,
  keyProblems,
  keyring,
  keyringFrom,
  openFields,
  openJson,
  openJsonArray,
  openText,
  parseKeys,
  rekeyFields,
  rekeyJson,
  rekeyJsonArray,
  rekeyText,
  sealJson,
  sealJsonArray,
  sealText,
} from "../lib/crypt.ts";
import { checkConfig, resolveConfig } from "../lib/config.ts";

const SESSION = "a-session-secret-of-more-than-32-characters";
const key = () => randomBytes(32).toString("base64");
const k1 = key();
const k2 = key();
const prod = (extra: Record<string, string> = {}) => ({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION, ...extra });

// Exactly how lib/auth.ts encryptToken wrote tokens before F.5.
const oldToken = (plain: string, secret = SESSION) =>
  new CompactEncrypt(new TextEncoder().encode(plain)).setProtectedHeader({ alg: "dir", enc: "A256GCM" }).encrypt(createHash("sha256").update(secret).digest());

test("format: v1.<kid>.<iv>.<ct>, a fresh iv each time, round trips any text", () => {
  const ring = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  const a = encrypt("Hello, Jane — see the contract ✓", ring);
  assert.match(a, /^v1\.k1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/);
  assert.notEqual(encrypt("Hello, Jane — see the contract ✓", ring), a, "random iv");
  assert.equal(decrypt(a, ring), "Hello, Jane — see the contract ✓");
  assert.equal(decrypt(encrypt("", ring), ring), "");
  assert.equal(keyIdOf(a), "k1");
  assert.ok(isSealed(a));
  assert.ok(!isSealed("v1.2 is out. Thanks"));
});

test("no ENCRYPTION_KEY: the key from SESSION_SECRET (s0), and tokens written before key ids still decrypt", async () => {
  const ring = keyringFrom(prod());
  assert.equal(ring.current, "s0");
  const before = await oldToken("1//refresh-token-from-google");
  assert.equal(keyIdOf(before), "s0", "an unprefixed value reads as s0");
  assert.equal(decrypt(before, ring), "1//refresh-token-from-google");
  assert.match(encrypt("x", ring), /^v1\.s0\./);
  // Setting ENCRYPTION_KEY later keeps s0 readable, and new values use the new key.
  const later = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  assert.equal(later.current, "k1");
  assert.equal(decrypt(before, later), "1//refresh-token-from-google");
  assert.equal(decrypt(encrypt("y", ring), later), "y");
});

test("demo with no SESSION_SECRET has its fixed key; production with no key refuses", () => {
  assert.equal(keyringFrom({ DEMO_MODE: "1" }).current, "s0");
  assert.throws(() => keyringFrom({ GOOGLE_CLIENT_ID: "id" }), /SESSION_SECRET must be set/);
  const onlyNew = keyringFrom({ GOOGLE_CLIENT_ID: "id", ENCRYPTION_KEY: `k1:${k1}` });
  assert.equal(onlyNew.current, "k1");
  assert.throws(() => decrypt(encrypt("x", keyringFrom(prod())), onlyNew), /SESSION_SECRET \(s0\), and SESSION_SECRET isn't set/);
});

test("rotation: the first key writes, the others still read; a key taken away fails loudly by name", () => {
  const one = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  const both = keyringFrom(prod({ ENCRYPTION_KEY: `k2:${k2}, k1:${k1}` }));
  const onlyTwo = keyringFrom(prod({ ENCRYPTION_KEY: `k2:${k2}` }));
  const old = encrypt("the body", one);
  assert.equal(both.current, "k2");
  assert.equal(decrypt(old, both), "the body");
  const moved = rekeyText(old, both)!;
  assert.equal(keyIdOf(moved), "k2");
  assert.equal(decrypt(moved, onlyTwo), "the body");
  assert.equal(rekeyText(moved, both), null, "already on the newest key");
  assert.throws(() => decrypt(old, onlyTwo), /encrypted with key k1, which is not in ENCRYPTION_KEY/);
});

test("a wrong key or a changed value fails loudly, never as wrong text", () => {
  const right = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  const wrong = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k2}` }));
  const v = encrypt("secret", right);
  assert.throws(() => decrypt(v, wrong), /Could not decrypt a value encrypted with key k1/);
  const parts = v.split(".");
  const flipped = [parts[0], parts[1], parts[2], (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1)].join(".");
  assert.throws(() => decrypt(flipped, right), /Could not decrypt/);
  // The key id is bound to the value: relabelling it as another key's fails too.
  const both = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1},k9:${k1}` }));
  assert.throws(() => decrypt(v.replace("v1.k1.", "v1.k9."), both), /Could not decrypt/);
  assert.throws(() => decrypt("plain text", right), /Not an encrypted value/);
});

test("ENCRYPTION_KEY problems are listed for the boot checklist and stop encryption", () => {
  assert.deepEqual(parseKeys(`k1:${k1}`).problems, []);
  const bad = keyProblems({ ENCRYPTION_KEY: `${k1},s0:${k1},k1:short,k2:${k2},k2:${k1},bad id:${k1}` });
  assert.equal(bad.length, 5);
  assert.match(bad[0], /no key id/);
  assert.match(bad[1], /s0 is reserved/);
  assert.match(bad[2], /not 32 bytes/);
  assert.match(bad[3], /used twice/);
  assert.match(bad[4], /1–32 letters/);
  assert.throws(() => keyringFrom(prod({ ENCRYPTION_KEY: "k1:short" })), /ENCRYPTION_KEY: key 1 \(k1\) is not 32 bytes/);
  // base64url keys are fine too.
  assert.deepEqual(parseKeys(`k1:${randomBytes(32).toString("base64url")}`).problems, []);
});

test("boot checklist: unset is a note, malformed is an error (demo included)", () => {
  const env = { ...prod(), ALLOWED_EMAILS: "a@b.c" };
  const c = checkConfig(resolveConfig({}, env).config, env);
  assert.match(c.find((x) => x.key === "ENCRYPTION_KEY")!.message, /using|from SESSION_SECRET/);
  assert.equal(c.find((x) => x.key === "ENCRYPTION_KEY")!.level, "info");
  const set = { ...env, ENCRYPTION_KEY: `k1:${k1}` };
  assert.equal(checkConfig(resolveConfig({}, set).config, set).filter((x) => x.key === "ENCRYPTION_KEY").length, 0);
  const demo = { DEMO_MODE: "1", ENCRYPTION_KEY: "nope" };
  assert.equal(checkConfig(resolveConfig({}, demo).config, demo).find((x) => x.key === "ENCRYPTION_KEY")!.level, "error");
});

test("keyring() follows the env it is given", () => {
  assert.equal(keyring(prod()).current, "s0");
  assert.equal(keyring(prod({ ENCRYPTION_KEY: `k7:${k1}` })).current, "k7");
});

test("stored content: sealed on write; plain rows from before, and drivers that hand jsonb back as text, read as they are", () => {
  const ring = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  const mail = { to: [{ email: "jane@client.com" }], subject: "Contract", html: "<p>The price is 50k</p>" };
  const param = sealJson(mail, ring)!;
  assert.ok(!param.includes("The price is 50k") && !param.includes("Contract"));
  const parsed = JSON.parse(param); // what Neon or PGlite hands back for that jsonb
  assert.deepEqual(openJson(parsed, ring), mail);
  assert.deepEqual(openJson(param, ring), mail, "jsonb as text");
  assert.deepEqual(openJson(mail, ring), mail, "a plain row from before F.5");
  assert.deepEqual(openJson(JSON.stringify(mail), ring), mail, "a plain row as text");
  assert.equal(openJson(null, ring), null);
  assert.equal(sealJson(null, ring), null);

  const hist = JSON.parse(sealJsonArray([{ v: 1 }, { v: 2 }], ring));
  assert.deepEqual(openJsonArray([{ v: 0 }, ...hist], ring), [{ v: 0 }, { v: 1 }, { v: 2 }], "old plain entries and new sealed ones");
  assert.deepEqual(openJsonArray(null, ring), []);

  const profile = { identity: JSON.parse(sealJson({ summary: "Founder" }, ring)!), persona: { name: "Alex" } };
  assert.deepEqual(openFields(profile, ring), { identity: { summary: "Founder" }, persona: { name: "Alex" } });

  assert.equal(sealText("", ring), "");
  assert.equal(openText(sealText("make it shorter", ring), ring), "make it shorter");
  assert.equal(openText("an old plain note", ring), "an old plain note");
});

test("re-key: plain values get encrypted, other keys move to the newest, current ones are left", () => {
  const one = keyringFrom(prod({ ENCRYPTION_KEY: `k1:${k1}` }));
  const both = keyringFrom(prod({ ENCRYPTION_KEY: `k2:${k2},k1:${k1}` }));
  const body = { html: "<p>hi</p>" };
  // json
  const plainJson = rekeyJson(body, both)!;
  assert.deepEqual(openJson(JSON.parse(plainJson), both), body);
  const k1Json = JSON.parse(sealJson(body, one)!);
  assert.match(JSON.parse(rekeyJson(k1Json, both)!), /^v1\.k2\./);
  assert.equal(rekeyJson(JSON.parse(plainJson), both), null);
  assert.equal(rekeyJson(null, both), null);
  // arrays
  const mixed = [body, k1Json];
  const arr = JSON.parse(rekeyJsonArray(mixed, both)!);
  assert.ok(arr.every((x: string) => keyIdOf(x) === "k2"));
  assert.equal(rekeyJsonArray(arr, both), null);
  assert.equal(rekeyJsonArray([], both), null);
  // fields
  const f = JSON.parse(rekeyFields({ voice: { text: "short" }, identity: k1Json }, both)!);
  assert.deepEqual(openFields(f, both), { voice: { text: "short" }, identity: body });
  assert.equal(rekeyFields(f, both), null);
  assert.equal(rekeyFields({}, both), null);
  // text
  assert.equal(rekeyText("", both), null);
  assert.equal(decrypt(rekeyText("ya29.plain-access-token", both)!, both), "ya29.plain-access-token");
});
