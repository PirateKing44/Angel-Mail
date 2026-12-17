// Connect Zoom (roadmap UI.24): each person signs in to their own Zoom account once, and the meetings
// Create a Meeting makes go on that account. Pure and tested (test/zoomauth.test.ts); lib/zoomconnect.ts
// runs it.
//
// The server needs a user-managed Zoom "General app" (Zoom App Marketplace → Develop → Build app):
// ZOOM_OAUTH_CLIENT_ID, ZOOM_OAUTH_CLIENT_SECRET, its redirect URL `<APP_URL>/api/zoom/callback`
// (ZOOM_OAUTH_REDIRECT_URL replaces it) and the scopes in ZOOM_SCOPES. A server that only has the older
// server-wide Server-to-Server app (ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET) keeps making
// every meeting on that one account, for anyone who hasn't connected their own.

import { createHmac, timingSafeEqual } from "node:crypto";
import { tenantSql } from "./tenancy.ts";

type Env = Record<string, string | undefined>;

// Create a meeting, delete it again (when the calendar step fails), and read who is signed in (to show
// which Zoom account is connected). Nothing that reads meetings, recordings or chat.
export const ZOOM_SCOPES = ["meeting:write:meeting", "meeting:delete:meeting", "user:read:user"];

export const ZOOM_AUTHORIZE = "https://zoom.us/oauth/authorize";
export const ZOOM_TOKEN = "https://zoom.us/oauth/token";
export const ZOOM_REVOKE = "https://zoom.us/oauth/revoke";
export const CALLBACK_PATH = "/api/zoom/callback";

export type ZoomOAuth = { clientId: string; clientSecret: string; redirectUri: string };

const has = (env: Env, k: string) => !!env[k]?.trim();

// The per-person Zoom app, or null when this server has none (then only the server-wide app, if any).
export function zoomOAuth(env: Env, appUrl: string): ZoomOAuth | null {
  if (!has(env, "ZOOM_OAUTH_CLIENT_ID") || !has(env, "ZOOM_OAUTH_CLIENT_SECRET")) return null;
  const redirectUri = (env.ZOOM_OAUTH_REDIRECT_URL?.trim() || `${appUrl.replace(/\/$/, "")}${CALLBACK_PATH}`).replace(/\/$/, "");
  return { clientId: env.ZOOM_OAUTH_CLIENT_ID!.trim(), clientSecret: env.ZOOM_OAUTH_CLIENT_SECRET!.trim(), redirectUri };
}

// The older server-wide Server-to-Server app: every meeting on one Zoom account.
export const serverZoom = (env: Env) => has(env, "ZOOM_ACCOUNT_ID") && has(env, "ZOOM_CLIENT_ID") && has(env, "ZOOM_CLIENT_SECRET");

// Boot checklist lines (lib/config.ts): half a setup is a warning, never a quiet fallback.
export function zoomChecks(env: Env): string[] {
  const out: string[] = [];
  const oauth = ["ZOOM_OAUTH_CLIENT_ID", "ZOOM_OAUTH_CLIENT_SECRET"];
  const set = oauth.filter((k) => has(env, k));
  if (set.length === 1) out.push(`${oauth.find((k) => !has(env, k))} missing: Connect Zoom needs both ${oauth.join(" and ")}.`);
  if (set.length === 2 && !has(env, "ZOOM_WEBHOOK_SECRET_TOKEN")) out.push("ZOOM_WEBHOOK_SECRET_TOKEN missing: when someone removes the app in Zoom, their Zoom connection here isn't deleted until they use it.");
  const s2s = ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"];
  const missing = s2s.filter((k) => !has(env, k));
  if (missing.length && missing.length < s2s.length) out.push(`${missing.join(", ")} missing: the server-wide Zoom app needs all three.`);
  return out;
}

export function authorizeUrl(o: ZoomOAuth, state: string): string {
  const p = new URLSearchParams({ response_type: "code", client_id: o.clientId, redirect_uri: o.redirectUri, state });
  return `${ZOOM_AUTHORIZE}?${p}`;
}

const basic = (o: ZoomOAuth) => `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`;

// The token request for a new code or a refresh. Zoom takes the client in a Basic header.
export function tokenRequest(o: ZoomOAuth, grant: { code: string } | { refresh: string }): { url: string; init: RequestInit } {
  const body = new URLSearchParams(
    "code" in grant ? { grant_type: "authorization_code", code: grant.code, redirect_uri: o.redirectUri } : { grant_type: "refresh_token", refresh_token: grant.refresh },
  );
  return { url: ZOOM_TOKEN, init: { method: "POST", headers: { authorization: basic(o), "content-type": "application/x-www-form-urlencoded" }, body: body.toString() } };
}

export function revokeRequest(o: ZoomOAuth, token: string): { url: string; init: RequestInit } {
  return { url: ZOOM_REVOKE, init: { method: "POST", headers: { authorization: basic(o), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString() } };
}

export type ZoomTokens = { access: string; refresh: string; expiresAt: number; scope: string };

// Zoom's token answer, or why it isn't one. `gone`: the grant was revoked or the refresh token is no
// longer valid (removed in Zoom, or replaced by another refresh); the person has to connect again.
export function readTokens(status: number, j: Record<string, unknown>, now: number): { ok: true; tokens: ZoomTokens } | { ok: false; gone: boolean; reason: string } {
  const access = typeof j.access_token === "string" ? j.access_token : "";
  const refresh = typeof j.refresh_token === "string" ? j.refresh_token : "";
  if (status >= 200 && status < 300 && access && refresh) {
    const secs = Number(j.expires_in) > 0 ? Number(j.expires_in) : 3600;
    return { ok: true, tokens: { access, refresh, expiresAt: now + secs * 1000, scope: typeof j.scope === "string" ? j.scope : "" } };
  }
  const reason = String(j.reason || j.error_description || j.error || `HTTP ${status}`).slice(0, 200);
  const gone = status === 400 || status === 401 ? /invalid_grant|invalid_token|invalid.*refresh|revoked|expired/i.test(`${j.error} ${j.reason} ${j.error_description}`) || status === 401 : false;
  return { ok: false, gone, reason };
}

// Granted scopes come back space-separated; a connection missing the meeting scope can't do its job.
export const canCreateMeetings = (scope: string) => !scope || scope.split(/\s+/).includes("meeting:write:meeting");

// The state carried through Zoom: signed by the server with the owner and a one-time nonce
// (signPurpose "zoom"). The nonce says how the flow started: "w." a browser tab of ours, which also
// holds the nonce in a cookie (checked on the way back), "a." the Mac app, whose sign-in pages open in
// the system browser without our session.
export type Start = "web" | "app";
export const nonceFor = (start: Start, random: string) => `${start === "app" ? "a" : "w"}.${random}`;
export const startOf = (nonce: string): Start | null => (nonce.startsWith("a.") ? "app" : nonce.startsWith("w.") ? "web" : null);

// What Settings and the meeting panel are told (/api/zoom GET): never a token.
export type ZoomStatus = {
  // Can a meeting get a Zoom link now? (connected, or the server-wide app)
  usable: boolean;
  // Is there a Connect Zoom button? (this server has the per-person app)
  canConnect: boolean;
  connected: { email: string; since: number } | null;
  // The server-wide app makes the meetings (no connection of the owner's own).
  server: boolean;
};

export function zoomStatus(o: { oauth: boolean; server: boolean; connection: { email: string; since: number } | null }): ZoomStatus {
  const connected = o.oauth ? o.connection : null;
  return { usable: !!connected || o.server, canConnect: o.oauth, connected, server: !connected && o.server };
}

// The words for a meeting that asked for Zoom when it can't have it.
export function zoomMissing(canConnect: boolean): string {
  return canConnect ? "Connect Zoom first, or pick Google Meet." : "Zoom isn't set up on this server. Pick Google Meet or no video.";
}

// ── Storage (migration 13) ───────────────────────────────────────────────────────────────────────
// One connection per person (the signed-in owner, not per inbox). Both tokens sealed (lib/stored.ts);
// `lease_until` lets one request refresh at a time: Zoom replaces the refresh token on every refresh,
// so two refreshing together would leave one holding a token Zoom no longer takes.
export const ZOOM_SCHEMA = `
create table if not exists zoom_connections (
  owner_email text primary key,
  zoom_user_id text not null default '',
  zoom_email text not null default '',
  access_token text not null,
  refresh_token_enc text not null,
  expires_at bigint not null,
  scope text not null default '',
  lease_until bigint,
  connected_at timestamptz not null default now(),
  refreshed_at timestamptz
);
${tenantSql("zoom_connections")}`;

export const SAVE_CONNECTION_SQL = `
insert into zoom_connections (owner_email, zoom_user_id, zoom_email, access_token, refresh_token_enc, expires_at, scope)
values ($1, $2, $3, $4, $5, $6, $7)
on conflict (owner_email) do update set zoom_user_id = excluded.zoom_user_id, zoom_email = excluded.zoom_email,
  access_token = excluded.access_token, refresh_token_enc = excluded.refresh_token_enc, expires_at = excluded.expires_at,
  scope = excluded.scope, lease_until = null, connected_at = now(), refreshed_at = null`;

export const READ_CONNECTION_SQL = "select zoom_email, access_token, refresh_token_enc, expires_at, scope, lease_until, extract(epoch from connected_at) * 1000 as connected_at from zoom_connections where owner_email = $1";

// One conditional update claims the refresh (N8): $2 now, $3 the lease's end.
export const CLAIM_REFRESH_SQL = "update zoom_connections set lease_until = $3 where owner_email = $1 and (lease_until is null or lease_until < $2) returning refresh_token_enc";

export const SAVE_REFRESH_SQL = "update zoom_connections set access_token = $2, refresh_token_enc = $3, expires_at = $4, scope = case when $5 = '' then scope else $5 end, lease_until = null, refreshed_at = now() where owner_email = $1";

export const RELEASE_REFRESH_SQL = "update zoom_connections set lease_until = null where owner_email = $1";

export const DELETE_CONNECTION_SQL = "delete from zoom_connections where owner_email = $1 returning refresh_token_enc";

// How long a refresh may hold the lease, and how close to expiry a token counts as expired.
export const LEASE_MS = 20_000;
export const EARLY_MS = 60_000;
export const fresh = (expiresAt: number, now: number) => expiresAt - EARLY_MS > now;

// ── Zoom's notices (ZOOM.1, Marketplace review): /api/zoom/deauthorize ──────────────────────────────
// Zoom signs each notice with the app's secret token (ZOOM_WEBHOOK_SECRET_TOKEN, from the app's Access
// page): header x-zm-signature = "v0=" + HMAC-SHA256(token, "v0:<x-zm-request-timestamp>:<raw body>").
// Notices older than WEBHOOK_SKEW_MS are refused, so a captured one can't be replayed later.
export const WEBHOOK_SKEW_MS = 5 * 60_000;

export const zoomSignature = (secret: string, timestamp: string, body: string) => `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;

export function verifyZoomNotice(secret: string, h: { signature: string | null; timestamp: string | null }, body: string, now: number): boolean {
  if (!secret || !h.signature || !h.timestamp || !/^\d{9,13}$/.test(h.timestamp)) return false;
  const t = Number(h.timestamp) * (h.timestamp.length <= 10 ? 1000 : 1);
  if (Math.abs(now - t) > WEBHOOK_SKEW_MS) return false;
  const want = Buffer.from(zoomSignature(secret, h.timestamp, body));
  const got = Buffer.from(h.signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

// Zoom checks the address when it is saved (event endpoint.url_validation): echo the plain token with
// its HMAC.
export const urlValidation = (secret: string, plainToken: string) => ({ plainToken, encryptedToken: createHmac("sha256", secret).update(plainToken).digest("hex") });

export type ZoomNotice = { kind: "validate"; plainToken: string } | { kind: "removed"; userId: string; clientId: string } | { kind: "other"; event: string };

export function readNotice(body: unknown): ZoomNotice | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { event?: unknown; payload?: Record<string, unknown> };
  const event = typeof b.event === "string" ? b.event : "";
  const p = b.payload && typeof b.payload === "object" ? b.payload : {};
  if (event === "endpoint.url_validation" && typeof p.plainToken === "string" && p.plainToken.length <= 200) return { kind: "validate", plainToken: p.plainToken };
  if (event === "app_deauthorized" && typeof p.user_id === "string" && p.user_id) return { kind: "removed", userId: p.user_id.slice(0, 100), clientId: typeof p.client_id === "string" ? p.client_id : "" };
  return event ? { kind: "other", event: event.slice(0, 60) } : null;
}

// Someone removed Angel Mail in Zoom: every connection of that Zoom user goes (across accounts, run as
// the system). Zoom has already revoked the tokens.
export const FORGET_ZOOM_USER_SQL = "delete from zoom_connections where zoom_user_id = $1 returning owner_email, account_id";
