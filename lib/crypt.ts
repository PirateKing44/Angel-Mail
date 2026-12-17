// Encryption at rest (docs/ROADMAP.md F.5, docs/OPEN-SOURCE-PLAN.md 5.2): Google tokens, AI provider
// keys and the mail content Sterling Mail keeps (lib/stored.ts lists the columns) are stored as
//   v1.<key id>.<iv>.<ciphertext + tag>       (AES-256-GCM, base64url parts, "v1.<key id>" as AAD)
// Keys come from ENCRYPTION_KEY: one or several `kid:base64` (32 bytes each), comma-separated; the first
// encrypts new values, the others still decrypt, so a key can be rotated (add the new one first, run the
// re-key, then drop the old one). Without ENCRYPTION_KEY the key is the one derived from SESSION_SECRET
// exactly as before (key id `s0`), so nothing new needs setting. Values written before key ids (a JWE,
// `alg: dir`, `enc: A256GCM`, under that same key) are read as `s0`.
// Pure apart from reading process.env in keyring(); everything takes the keyring as an argument.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { isDemoEnv } from "./config.ts";

type Env = Record<string, string | undefined>;

export type Keyring = {
  current: string; // the key id new values are written with
  keys: Map<string, Buffer>;
};

// The key id of the SESSION_SECRET-derived key; reserved, so ENCRYPTION_KEY can't name a key s0.
export const SESSION_KID = "s0";
const KID = /^[A-Za-z0-9_-]{1,32}$/;
// 32 bytes in base64 or base64url: 43 characters, one optional "=".
const KEY32 = /^[A-Za-z0-9+/_-]{43}=?$/;
const SEALED = /^v1\.([A-Za-z0-9_-]{1,32})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;
const JWE = /^(eyJ[A-Za-z0-9_-]*)\.\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)\.([A-Za-z0-9_-]+)$/;

export class CryptError extends Error {}

// The key derived from SESSION_SECRET, as lib/auth.ts has always derived it (the demo's fixed one
// when it is unset in demo mode). Null when there is none.
function sessionKey(env: Env): Buffer | null {
  const s = env.SESSION_SECRET;
  if (s && s.length >= 32) return createHash("sha256").update(s).digest();
  if (isDemoEnv(env)) return createHash("sha256").update("sterling-mail-demo-only").digest();
  return null;
}

// ENCRYPTION_KEY as a list of keys, and what is wrong with it. Never throws (the boot check reads it).
export function parseKeys(value: string | undefined): { keys: [string, Buffer][]; problems: string[] } {
  const keys: [string, Buffer][] = [];
  const problems: string[] = [];
  const parts = (value || "").split(",").map((p) => p.trim()).filter(Boolean);
  for (const [i, part] of parts.entries()) {
    const at = part.indexOf(":");
    const kid = at > 0 ? part.slice(0, at).trim() : "";
    const b64 = at > 0 ? part.slice(at + 1).trim() : part;
    const n = `key ${i + 1}${kid ? ` (${kid})` : ""}`;
    if (!kid) problems.push(`${n} has no key id: write it as id:base64, for example k1:$(openssl rand -base64 32)`);
    else if (!KID.test(kid)) problems.push(`${n}: a key id is 1–32 letters, digits, - or _`);
    else if (kid === SESSION_KID) problems.push(`${n}: the key id s0 is reserved for the key from SESSION_SECRET`);
    else if (keys.some(([k]) => k === kid)) problems.push(`${n}: the key id is used twice`);
    else if (!KEY32.test(b64)) problems.push(`${n} is not 32 bytes of base64 (openssl rand -base64 32)`);
    else keys.push([kid, Buffer.from(b64, "base64")]);
  }
  return { keys, problems };
}

// What the boot checklist says about the keys (lib/config.ts).
export function keyProblems(env: Env): string[] {
  return parseKeys(env.ENCRYPTION_KEY).problems;
}

// The keys from this env. Throws on a malformed ENCRYPTION_KEY rather than writing with another key.
export function keyringFrom(env: Env): Keyring {
  const { keys, problems } = parseKeys(env.ENCRYPTION_KEY);
  if (problems.length) throw new CryptError(`ENCRYPTION_KEY: ${problems.join("; ")}`);
  const map = new Map<string, Buffer>(keys);
  const s0 = sessionKey(env);
  if (s0) map.set(SESSION_KID, s0);
  if (!map.size) throw new CryptError("SESSION_SECRET must be set (32+ characters), or ENCRYPTION_KEY.");
  return { current: keys[0]?.[0] ?? SESSION_KID, keys: map };
}

let cached: { sig: string; ring: Keyring } | null = null;
// The keyring for this server, rebuilt only when the env it comes from changes (tests change it).
export function keyring(env: Env = process.env): Keyring {
  const sig = createHash("sha256").update(`${env.ENCRYPTION_KEY ?? ""}\n${env.SESSION_SECRET ?? ""}\n${isDemoEnv(env)}`).digest("hex");
  if (cached?.sig !== sig) cached = { sig, ring: keyringFrom(env) };
  return cached.ring;
}

const b64 = (b: Buffer) => b.toString("base64url");

export function encrypt(plain: string, ring: Keyring = keyring()): string {
  const kid = ring.current;
  const key = ring.keys.get(kid)!;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(`v1.${kid}`));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final(), c.getAuthTag()]);
  return `v1.${kid}.${b64(iv)}.${b64(ct)}`;
}

function open(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer, aad: Buffer, kid: string): string {
  try {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(aad);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch {
    throw new CryptError(`Could not decrypt a value encrypted with key ${kid}: the key is wrong or the value is damaged.`);
  }
}

function missing(kid: string): CryptError {
  return new CryptError(
    kid === SESSION_KID
      ? "A value was encrypted with the key from SESSION_SECRET (s0), and SESSION_SECRET isn't set."
      : `A value was encrypted with key ${kid}, which is not in ENCRYPTION_KEY. Add it back (after the new key) to read it.`,
  );
}

export function decrypt(enc: string, ring: Keyring = keyring()): string {
  const v = SEALED.exec(enc);
  if (v) {
    const [, kid, iv, body] = v;
    const key = ring.keys.get(kid);
    if (!key) throw missing(kid);
    const all = Buffer.from(body, "base64url");
    if (all.length < 16) throw new CryptError(`Could not decrypt a value encrypted with key ${kid}: it is too short.`);
    return open(key, Buffer.from(iv, "base64url"), all.subarray(0, -16), all.subarray(-16), Buffer.from(`v1.${kid}`), kid);
  }
  const j = JWE.exec(enc);
  if (j) {
    // Before key ids: compact JWE, direct key, A256GCM; the AAD is the protected header as written.
    const [, header, iv, ct, tag] = j;
    let h: { alg?: string; enc?: string } = {};
    try {
      h = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
    } catch {
      /* falls through to the error below */
    }
    if (h.alg !== "dir" || h.enc !== "A256GCM") throw new CryptError("Not an encrypted value (v1.<key id>.… or the older JWE).");
    const key = ring.keys.get(SESSION_KID);
    if (!key) throw missing(SESSION_KID);
    return open(key, Buffer.from(iv, "base64url"), Buffer.from(ct, "base64url"), Buffer.from(tag, "base64url"), Buffer.from(header, "ascii"), SESSION_KID);
  }
  throw new CryptError("Not an encrypted value (v1.<key id>.… or the older JWE).");
}

// Is this a value in the current format?
export const isSealed = (v: unknown): v is string => typeof v === "string" && SEALED.test(v);

// The key id a stored value was written with: its own, `s0` for the older JWE, null for plain text.
export function keyIdOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = SEALED.exec(v);
  if (m) return m[1];
  return JWE.test(v) ? SESSION_KID : null;
}

// ── Stored content (lib/stored.ts) ─────────────────────────────────────────────────────────────
// A jsonb column keeps its type: the ciphertext is stored as a jsonb string. Rows written before
// F.5 are plain jsonb and read as they are; so is text that isn't a sealed value.

// A text column's value to store. Empty stays empty.
export const sealText = (s: string, ring?: Keyring): string => (s ? encrypt(s, ring) : s);

// A text column's value as read.
export const openText = (s: string | null | undefined, ring?: Keyring): string => (s && isSealed(s) ? decrypt(s, ring) : s || "");

// One value inside a jsonb column: decrypted when it is a sealed string, else as it is.
export const openValue = (v: unknown, ring?: Keyring): unknown => (isSealed(v) ? JSON.parse(decrypt(v, ring)) : v);

// A jsonb column as the driver hands it over: parsed (Neon, PGlite), or as text (some drivers).
export function storedForm(v: unknown): unknown {
  return typeof v === "string" && !isSealed(v) ? JSON.parse(v) : v;
}

// The parameter for `$n::jsonb` that stores `v` encrypted; null stays null.
export const sealJson = (v: unknown, ring?: Keyring): string | null => (v === null || v === undefined ? null : JSON.stringify(encrypt(JSON.stringify(v), ring)));

// A jsonb column read back: null, a plain value from before, or the sealed one.
export function openJson<T>(v: unknown, ring?: Keyring): T | null {
  if (v === null || v === undefined) return null;
  return openValue(storedForm(v), ring) as T;
}

// A jsonb array whose entries are sealed one by one, so `col || $n::jsonb` still appends.
export const sealJsonArray = (items: unknown[], ring?: Keyring): string => JSON.stringify(items.map((x) => encrypt(JSON.stringify(x), ring)));

export function openJsonArray<T>(v: unknown, ring?: Keyring): T[] {
  const a = openJson<unknown>(v, ring);
  return Array.isArray(a) ? (a.map((x) => openValue(x, ring)) as T[]) : [];
}

// A jsonb object whose values are sealed one by one, so `col || jsonb_build_object(k, $n::jsonb)`
// still merges a single key.
export function openFields(v: unknown, ring?: Keyring): Record<string, unknown> {
  const o = openJson<unknown>(v, ring);
  if (!o || typeof o !== "object" || Array.isArray(o)) return {};
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, openValue(x, ring)]));
}

// ── Re-keying ──────────────────────────────────────────────────────────────────────────────────
// Each returns the new value to store (written with the current key), or null when it already is.
// Plain values from before F.5 are encrypted on the way.

const current = (v: unknown, ring: Keyring) => isSealed(v) && keyIdOf(v) === ring.current;

export function rekeyText(v: string | null | undefined, ring: Keyring): string | null {
  if (!v || current(v, ring)) return null;
  return encrypt(keyIdOf(v) ? decrypt(v, ring) : v, ring);
}

export function rekeyJson(v: unknown, ring: Keyring): string | null {
  if (v === null || v === undefined) return null;
  const s = storedForm(v);
  return current(s, ring) ? null : sealJson(openValue(s, ring), ring);
}

export function rekeyJsonArray(v: unknown, ring: Keyring): string | null {
  const a = v === null || v === undefined ? [] : storedForm(v);
  if (!Array.isArray(a) || a.every((x) => current(x, ring))) return null;
  return sealJsonArray(a.map((x) => openValue(x, ring)), ring);
}

export function rekeyFields(v: unknown, ring: Keyring): string | null {
  const o = v === null || v === undefined ? {} : storedForm(v);
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const entries = Object.entries(o as Record<string, unknown>);
  if (entries.every(([, x]) => current(x, ring))) return null;
  return JSON.stringify(Object.fromEntries(entries.map(([k, x]) => [k, current(x, ring) ? x : encrypt(JSON.stringify(openValue(x, ring)), ring)])));
}
