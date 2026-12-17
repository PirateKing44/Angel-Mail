import "server-only";
import { q } from "./db.ts";
import { HttpError, isDemo } from "./auth.ts";
import { appUrl } from "./google.ts";
import { accessIn, accessOut } from "./stored.ts";
import { encrypt, openText } from "./crypt.ts";
import { log } from "./log.ts";
import {
  CLAIM_REFRESH_SQL,
  DELETE_CONNECTION_SQL,
  LEASE_MS,
  READ_CONNECTION_SQL,
  RELEASE_REFRESH_SQL,
  SAVE_CONNECTION_SQL,
  SAVE_REFRESH_SQL,
  fresh,
  readTokens,
  revokeRequest,
  serverZoom,
  tokenRequest,
  zoomMissing,
  zoomOAuth,
  zoomStatus,
  type ZoomOAuth,
  type ZoomStatus,
  type ZoomTokens,
} from "./zoomauth.ts";

// Connect Zoom (UI.24), the server half of lib/zoomauth.ts: the person's own Zoom connection, kept
// sealed in zoom_connections, refreshed one request at a time.

export const oauthApp = (): ZoomOAuth | null => zoomOAuth(process.env, appUrl());

type Row = { zoom_email: string; access_token: string; refresh_token_enc: string; expires_at: string | number; scope: string; lease_until: string | number | null; connected_at: string | number };

async function readRow(owner: string): Promise<Row | null> {
  return (await q<Row>(READ_CONNECTION_SQL, [owner]))[0] || null;
}

// The demo's pretend connection: on at start, switched by Disconnect and the demo's Connect Zoom page.
const demoZoom = globalThis as { __angelDemoZoom?: boolean };
export const setDemoZoom = (on: boolean) => void (demoZoom.__angelDemoZoom = on);

export async function statusFor(owner: string): Promise<ZoomStatus> {
  const oauth = !!oauthApp();
  if (isDemo()) return zoomStatus({ oauth: true, server: false, connection: demoZoom.__angelDemoZoom === false ? null : { email: "alex@example.com", since: Date.now() } });
  const row = oauth ? await readRow(owner) : null;
  return zoomStatus({ oauth, server: serverZoom(process.env), connection: row ? { email: row.zoom_email, since: Number(row.connected_at) } : null });
}

// Zoom's answer to a token request, read as tokens.
async function askTokens(app: ZoomOAuth, grant: { code: string } | { refresh: string }) {
  const { url, init } = tokenRequest(app, grant);
  const r = await fetch(url, { ...init, redirect: "error" });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return readTokens(r.status, j, Date.now());
}

// The code Zoom sent back to the callback becomes the owner's connection.
export async function connect(owner: string, code: string): Promise<{ email: string }> {
  const app = oauthApp();
  if (!app) throw new HttpError(404, "Zoom isn't set up on this server.");
  const t = await askTokens(app, { code });
  if (!t.ok) throw new HttpError(502, `Zoom didn't connect: ${t.reason}`);
  type Me = { id?: string; email?: string };
  const me: Me = await fetch("https://api.zoom.us/v2/users/me", { headers: { authorization: `Bearer ${t.tokens.access}` }, redirect: "error" })
    .then((r) => (r.ok ? (r.json() as Promise<Me>) : {}))
    .catch(() => ({}));
  await save(owner, t.tokens, String(me.id || ""), String(me.email || "").toLowerCase());
  log.info("zoom.connect", { scope: t.tokens.scope.split(/\s+/).length });
  return { email: String(me.email || "") };
}

async function save(owner: string, t: ZoomTokens, userId: string, email: string) {
  await q(SAVE_CONNECTION_SQL, [owner, userId, email, accessIn(t.access), encrypt(t.refresh), t.expiresAt, t.scope]);
}

// Disconnect: Zoom is told to forget the grant (best effort), then the row goes.
export async function disconnect(owner: string): Promise<boolean> {
  const rows = await q<{ refresh_token_enc: string }>(DELETE_CONNECTION_SQL, [owner]);
  const app = oauthApp();
  if (rows[0] && app) {
    const { url, init } = revokeRequest(app, openText(rows[0].refresh_token_enc));
    await fetch(url, { ...init, redirect: "error" }).catch(() => null);
  }
  return rows.length > 0;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A working access token from the owner's own connection, refreshed when it is about to expire; null
// when they haven't connected (or this server has no per-person app). A grant Zoom no longer accepts
// removes the connection and asks them to connect again.
export async function ownerToken(owner: string): Promise<string | null> {
  const app = oauthApp();
  if (!app) return null;
  for (let tries = 0; tries < 8; tries++) {
    const row = await readRow(owner);
    if (!row) return null;
    const now = Date.now();
    if (fresh(Number(row.expires_at), now)) return accessOut(row.access_token);
    const claimed = await q<{ refresh_token_enc: string }>(CLAIM_REFRESH_SQL, [owner, now, now + LEASE_MS]);
    if (!claimed[0]) {
      await wait(750); // another request is refreshing it; read again
      continue;
    }
    const t = await askTokens(app, { refresh: openText(claimed[0].refresh_token_enc) }).catch(() => null);
    if (t?.ok) {
      await q(SAVE_REFRESH_SQL, [owner, accessIn(t.tokens.access), encrypt(t.tokens.refresh), t.tokens.expiresAt, t.tokens.scope]);
      return t.tokens.access;
    }
    if (t && t.gone) {
      await q(DELETE_CONNECTION_SQL, [owner]);
      log.warn("zoom.gone", {});
      throw new HttpError(409, `Zoom needs connecting again. ${zoomMissing(true)}`);
    }
    await q(RELEASE_REFRESH_SQL, [owner]);
    throw new HttpError(502, `Zoom didn't answer: ${t ? t.reason : "no connection"}. Try again.`);
  }
  throw new HttpError(503, "Zoom is busy. Try again in a moment.");
}
