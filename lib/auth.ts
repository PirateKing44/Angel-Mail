import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { createHash } from "node:crypto";
import { config, isDemoEnv } from "./config.ts";
import { decrypt, encrypt } from "./crypt.ts";
import { log } from "./log.ts";
import { mayUse, readAllowList, soleOwner, type AllowList } from "./signin.ts";
import { DEMO_OWNER } from "./persona.ts";
import { ownWordsOnly } from "./errors.ts";

export const SESSION_COOKIE = "sm_session";
// Set on every browser the owner signs in with. The tracking pixel ignores opens that carry it,
// so reading your own sent mail never counts as the recipient opening it.
export const OWNER_COOKIE = "sm_owner";

// The demo rule lives in lib/config.ts (isDemoEnv, tested): production never runs the demo.
export function isDemo(): boolean {
  return isDemoEnv(process.env);
}

function secret(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) {
    if (isDemo()) return createHash("sha256").update("sterling-mail-demo-only").digest();
    throw new Error("SESSION_SECRET must be set (32+ characters).");
  }
  return createHash("sha256").update(s).digest();
}

// Who may use this server: one person in single tenancy, everyone listed in multi (lib/signin.ts).
export function allowList(): AllowList {
  const a = readAllowList(process.env);
  return config().tenancy === "multi" ? a : soleOwner(a);
}

export function allowedEmails(): string[] {
  return allowList().emails;
}

// ALLOWED_EMAILS, or an address at an ALLOWED_DOMAINS domain (lib/signin.ts). `verified` is Google's
// word at sign-in; a session or handoff code already made was checked when it was made.
export function mayUseApp(email: string, verified = true): boolean {
  return mayUse(email, allowList(), verified);
}

// May a session (or a handoff code) made earlier for this address still be used? The edition decides
// (lib/edition.ts): on a self-hosted copy the allowlist above, as before. Imported when first needed:
// the edition's code uses this file.
export async function mayKeepSession(email: string): Promise<boolean> {
  return (await import("./editionserver.ts")).edition().signIn.session(email);
}

// Is this owner still let in? A session is asked on every request (currentEmail); this is the same
// question for everything that works without one: agents' and workers' tokens, sign-ins from apps and
// background work (C13, C18). The demo has one owner, always in.
export async function ownerAllowed(owner: string): Promise<boolean> {
  return isDemo() || (await mayKeepSession(owner));
}

export async function signSession(email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(secret());
}

// Short-lived signed tokens for the Mac app, which signs in through the system browser:
// "handoff" carries a fresh sign-in back to the app (single use, 2 minutes); "link" lets the app's
// session vouch for an inbox added in the browser (5 minutes); "zoom" is Connect Zoom's state, the
// owner who started it (lib/zoomauth.ts, single use, 15 minutes).
export async function signPurpose(purpose: "handoff" | "link" | "zoom", email: string, ttl: string, nonce = ""): Promise<string> {
  return new SignJWT({ email, purpose, nonce }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(ttl).sign(secret());
}

export async function verifyPurpose(token: string, purpose: "handoff" | "link" | "zoom"): Promise<{ email: string; nonce: string } | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    if (payload.purpose !== purpose) return null;
    return { email: String(payload.email || "").toLowerCase(), nonce: String(payload.nonce || "") };
  } catch {
    return null;
  }
}

// The consent screen for an app connecting by OAuth (app/oauth/authorize) carries the checked request
// to /oauth/approve in one of these, bound to the signed-in owner, so the form can't be edited on the way.
export async function signConsent(email: string, request: Record<string, string>): Promise<string> {
  return new SignJWT({ email, purpose: "consent", request }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("15m").sign(secret());
}

export async function verifyConsent(token: string): Promise<{ email: string; request: Record<string, string> } | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    if (payload.purpose !== "consent" || typeof payload.request !== "object" || !payload.request) return null;
    return { email: String(payload.email || "").toLowerCase(), request: payload.request as Record<string, string> };
  } catch {
    return null;
  }
}

export async function currentEmail(): Promise<string | null> {
  if (isDemo()) return DEMO_OWNER;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (payload.purpose) return null; // handoff and link codes are never sessions
    const email = String(payload.email || "").toLowerCase();
    return (await mayKeepSession(email)) ? email : null;
  } catch {
    return null;
  }
}

// When this session's Google sign-in finished (ms), or null: what the operator's lock asks before a
// change (lib/edition.ts operatorRefusal). Sessions are only ever started by a sign-in and never renewed,
// so this is that sign-in's time. The demo never signs in: always now.
export async function signedInAt(): Promise<number | null> {
  if (isDemo()) return Date.now();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    return payload.purpose || typeof payload.iat !== "number" ? null : payload.iat * 1000;
  } catch {
    return null;
  }
}

// May this owner use the app now (lib/edition.ts access: the cloud asks for a live subscription)? A
// yes is remembered a minute per server; a no is asked again every time, so paying opens the app at
// once. Throws 402 with the edition's words.
const accessOk = new Map<string, number>();
export async function requireAccess(owner: string): Promise<void> {
  if (isDemo()) return;
  const at = accessOk.get(owner);
  if (at && Date.now() - at < 60_000) return;
  const a = await (await import("./editionserver.ts")).edition().access(owner);
  if (!a.ok) {
    accessOk.delete(owner);
    throw new HttpError(402, a.message);
  }
  accessOk.set(owner, Date.now());
}

export async function requireEmail(): Promise<string> {
  const email = await currentEmail();
  if (!email) throw new HttpError(401, "Not signed in");
  return email;
}

// Stored secrets (Google refresh tokens, AI provider keys): lib/crypt.ts, with the key from
// ENCRYPTION_KEY, else the one derived from SESSION_SECRET as before (key id s0). Tokens written before
// key ids still decrypt.
export async function encryptToken(plain: string): Promise<string> {
  return encrypt(plain);
}

export async function decryptToken(enc: string): Promise<string> {
  return decrypt(enc);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    // Seconds, sent as Retry-After (a rate limit's 429).
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export function apiError(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status, headers: e.retryAfter ? { "retry-after": String(e.retryAfter) } : undefined });
  log.error("api", e);
  // A body that isn't JSON is the caller's mistake; anything else unexpected is ours, and its text stays here.
  if (e instanceof SyntaxError) return Response.json({ error: "That request couldn't be read." }, { status: 400 });
  return Response.json({ error: ownWordsOnly(e) }, { status: 500 });
}
