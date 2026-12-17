import "server-only";
import { q } from "./db.ts";
import { encryptToken, decryptToken, HttpError } from "./auth.ts";
import { GOOGLE_SCOPES, redirectUriFor } from "./signin.ts";
import { accessIn, accessOut } from "./stored.ts";
import { forOwner } from "./tenants.ts";
import { policyRefused } from "./tenancy.ts";
import { APP_NAME } from "./brand.ts";

// What Google is asked for lives in lib/signin.ts, where /setup reads it too.
export const SCOPES = GOOGLE_SCOPES;

export function appUrl(): string {
  return (process.env.APP_URL || "http://localhost:3400").replace(/\/$/, "");
}

function redirectUri(): string {
  return redirectUriFor(appUrl());
}

// With `chooseAccount`, Google always shows the account picker so another inbox can be added.
export function authUrl(state: string, chooseAccount = false, loginHint = ""): string {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || "",
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: chooseAccount ? "select_account consent" : "consent",
    include_granted_scopes: "true",
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

type TokenResponse = { access_token: string; expires_in: number; refresh_token?: string; id_token?: string; error?: string };

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
      ...body,
    }),
  });
  const j = (await r.json()) as TokenResponse & { error_description?: string };
  if (!r.ok) throw new HttpError(401, `Google token error: ${j.error_description || j.error || r.status}`);
  return j;
}

// `verified`: Google says the address is the account's own (ALLOWED_DOMAINS needs it, lib/signin.ts).
// The inbox is kept in the account of `ownerOf(email, verified)` (lib/tenants.ts forOwner): the
// sign-in itself, or the owner adding it. null (not allowed): not kept. `ownerOf` may be async (the edition's admission, lib/edition.ts), and runs before
// anything is stored.
// `keep: false` (adding an inbox from an app, lib/linkconfirm.ts): Google's tokens come back instead of
// being stored, and `ownerOf` isn't asked.
export async function exchangeCode(
  code: string,
  ownerOf: (email: string, verified: boolean) => string | null | Promise<string | null> = (e) => e,
  opts: { keep?: boolean } = {},
): Promise<{ email: string; name: string; verified: boolean; tokens?: TokenResponse }> {
  const t = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri() });
  const info = (await (
    await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${t.access_token}` } })
  ).json()) as { email?: string; name?: string; email_verified?: boolean | string };
  const email = String(info.email || "").toLowerCase();
  if (!email) throw new HttpError(401, "Google did not return an email address");
  const verified = info.email_verified === true || info.email_verified === "true";
  if (opts.keep === false) return { email, name: info.name || "", verified, tokens: t };
  // Refused: nothing of theirs is kept, in either mode.
  const owner = await ownerOf(email, verified);
  if (owner) await forOwner(owner, () => keepTokens(email, info.name || "", t));
  return { email, name: info.name || "", verified };
}

// An inbox already in another account (only possible in multi mode). Names only the inbox, never the
// other account or its members.
export const inboxElsewhere = (email: string) =>
  `${email} is already in another ${APP_NAME} account. Remove it from that account first, or sign in to that account instead.`;

// Tokens a confirmed app link brought (app/api/auth/link-confirm), kept for the owner who confirmed.
export async function keepGrant(owner: string, email: string, name: string, t: TokenResponse): Promise<void> {
  await forOwner(owner, () => keepTokens(email, name, t));
}

async function keepTokens(email: string, name: string, t: TokenResponse): Promise<void> {
  const existing = await q<{ refresh_token_enc: string }>("select refresh_token_enc from google_accounts where email = $1", [email]);
  const refreshEnc = t.refresh_token ? await encryptToken(t.refresh_token) : existing[0]?.refresh_token_enc;
  if (!refreshEnc) throw new HttpError(401, "Google did not return a refresh token; remove the app's access in your Google account and sign in again.");
  try {
    await q(
      `insert into google_accounts (email, name, refresh_token_enc, access_token, access_expires_at, updated_at)
       values ($1, $2, $3, $4, $5, now())
       on conflict (email) do update set name = excluded.name, refresh_token_enc = excluded.refresh_token_enc,
         access_token = excluded.access_token, access_expires_at = excluded.access_expires_at, updated_at = now()`,
      [email, name, refreshEnc, accessIn(t.access_token), Date.now() + (t.expires_in - 60) * 1000],
    );
  } catch (e) {
    // Multi mode: the inbox is already another account's (lib/tenancy.ts policy), so the update is refused.
    // An inbox belongs to one account at a time; say so instead of a 500.
    if (policyRefused(e)) throw new HttpError(409, inboxElsewhere(email));
    throw e;
  }
  tokens.delete(email); // this instance may hold the token from before (revoked if access was removed)
}

// Access tokens this server instance already holds, so a request that makes several Gmail calls
// reads the database once rather than before every call.
const tokens = new Map<string, { token: string; until: number }>();
// An inbox that was removed: what this instance still holds goes with it.
export const forgetAccess = (email: string) => void tokens.delete(email);

function readAccess(v: string): string | null {
  try {
    return accessOut(v);
  } catch {
    return null;
  }
}

// `refused`: a token Google just answered 401 for. Removing the app's access at Google and signing
// in again stores new tokens, but other server instances still hold the old access token in
// memory for up to an hour; callers retry once with whatever is newer, or a fresh one.
export async function accessToken(email: string, refused?: string): Promise<string> {
  const held = tokens.get(email);
  if (held && held.until > Date.now() && held.token !== refused) return held.token;
  if (refused) tokens.delete(email);
  const rows = await q<{ refresh_token_enc: string; access_token: string | null; access_expires_at: string | null }>(
    "select refresh_token_enc, access_token, access_expires_at from google_accounts where email = $1",
    [email],
  );
  const row = rows[0];
  if (!row) throw new HttpError(401, "Mailbox not connected");
  // Stored encrypted like the refresh token (lib/stored.ts); one that can't be read is fetched again.
  const stored = row.access_token && Number(row.access_expires_at) > Date.now() ? readAccess(row.access_token) : null;
  if (stored && stored !== refused) {
    tokens.set(email, { token: stored, until: Number(row.access_expires_at) });
    return stored;
  }
  const t = await tokenRequest({ refresh_token: await decryptToken(row.refresh_token_enc), grant_type: "refresh_token" });
  await q("update google_accounts set access_token = $2, access_expires_at = $3, updated_at = now() where email = $1", [
    email,
    accessIn(t.access_token),
    Date.now() + (t.expires_in - 60) * 1000,
  ]);
  tokens.set(email, { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 });
  return t.access_token;
}

// fetch with the inbox's access token, once more with a newer one if Google answers 401 (above).
export async function googleFetch(email: string, url: string, init?: RequestInit): Promise<Response> {
  const go = (token: string) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } });
  const token = await accessToken(email);
  const r = await go(token);
  return r.status === 401 ? go(await accessToken(email, token)) : r;
}

export async function accountName(email: string): Promise<string> {
  const rows = await q<{ name: string }>("select name from google_accounts where email = $1", [email]);
  return rows[0]?.name || "";
}
