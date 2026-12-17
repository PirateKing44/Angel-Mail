import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  CLAIM_REFRESH_SQL,
  FORGET_ZOOM_USER_SQL,
  readNotice,
  urlValidation,
  verifyZoomNotice,
  zoomSignature,
  DELETE_CONNECTION_SQL,
  READ_CONNECTION_SQL,
  SAVE_CONNECTION_SQL,
  SAVE_REFRESH_SQL,
  ZOOM_SCHEMA,
  ZOOM_SCOPES,
  authorizeUrl,
  canCreateMeetings,
  fresh,
  nonceFor,
  readTokens,
  revokeRequest,
  serverZoom,
  startOf,
  tokenRequest,
  zoomChecks,
  zoomMissing,
  zoomOAuth,
  zoomStatus,
} from "../lib/zoomauth.ts";

const ENV = { ZOOM_OAUTH_CLIENT_ID: "cid", ZOOM_OAUTH_CLIENT_SECRET: "sec" };

test("the per-person app needs both keys; the redirect is APP_URL's callback unless replaced", () => {
  assert.equal(zoomOAuth({}, "https://app.example.com"), null);
  assert.equal(zoomOAuth({ ZOOM_OAUTH_CLIENT_ID: "cid" }, "https://app.example.com"), null);
  assert.deepEqual(zoomOAuth(ENV, "https://app.example.com/"), { clientId: "cid", clientSecret: "sec", redirectUri: "https://app.example.com/api/zoom/callback" });
  assert.equal(zoomOAuth({ ...ENV, ZOOM_OAUTH_REDIRECT_URL: "https://x.example.com/z/" }, "https://app.example.com")!.redirectUri, "https://x.example.com/z");
});

test("boot checks: half a setup warns, none or all is quiet", () => {
  assert.deepEqual(zoomChecks({}), []);
  assert.match(zoomChecks(ENV)[0], /ZOOM_WEBHOOK_SECRET_TOKEN missing/);
  assert.deepEqual(zoomChecks({ ...ENV, ZOOM_WEBHOOK_SECRET_TOKEN: "t" }), []);
  assert.match(zoomChecks({ ZOOM_OAUTH_CLIENT_ID: "x" })[0], /ZOOM_OAUTH_CLIENT_SECRET missing/);
  assert.match(zoomChecks({ ZOOM_ACCOUNT_ID: "a" })[0], /ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET missing/);
  assert.equal(serverZoom({ ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c" }), true);
  assert.equal(serverZoom({ ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b" }), false);
});

test("authorize URL, token and revoke requests carry the client the way Zoom takes it", () => {
  const o = zoomOAuth(ENV, "https://app.example.com")!;
  const u = new URL(authorizeUrl(o, "st&ate"));
  assert.equal(u.origin + u.pathname, "https://zoom.us/oauth/authorize");
  assert.equal(u.searchParams.get("client_id"), "cid");
  assert.equal(u.searchParams.get("redirect_uri"), "https://app.example.com/api/zoom/callback");
  assert.equal(u.searchParams.get("state"), "st&ate");
  assert.equal(u.searchParams.get("response_type"), "code");
  const code = tokenRequest(o, { code: "c1" });
  const auth = `Basic ${Buffer.from("cid:sec").toString("base64")}`;
  assert.equal((code.init.headers as Record<string, string>).authorization, auth);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(code.init.body))), { grant_type: "authorization_code", code: "c1", redirect_uri: o.redirectUri });
  const ref = tokenRequest(o, { refresh: "r1" });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(ref.init.body))), { grant_type: "refresh_token", refresh_token: "r1" });
  assert.equal(new URLSearchParams(String(revokeRequest(o, "r1").init.body)).get("token"), "r1");
  assert.deepEqual(ZOOM_SCOPES, ["meeting:write:meeting", "meeting:delete:meeting", "user:read:user"]);
});

test("token answers: tokens with an expiry, or why not and whether the grant is gone", () => {
  const ok = readTokens(200, { access_token: "a", refresh_token: "r", expires_in: 3599, scope: "meeting:write:meeting user:read:user" }, 1000);
  assert.deepEqual(ok, { ok: true, tokens: { access: "a", refresh: "r", expiresAt: 1000 + 3599_000, scope: "meeting:write:meeting user:read:user" } });
  assert.equal(readTokens(200, { access_token: "a" }, 0).ok, false);
  const gone = readTokens(400, { reason: "Invalid Token!", error: "invalid_grant" }, 0);
  assert.deepEqual(gone, { ok: false, gone: true, reason: "Invalid Token!" });
  assert.equal((readTokens(401, {}, 0) as { gone: boolean }).gone, true);
  assert.equal((readTokens(500, { reason: "down" }, 0) as { gone: boolean }).gone, false);
  assert.equal((readTokens(400, { error: "invalid_request" }, 0) as { gone: boolean }).gone, false);
  assert.equal(canCreateMeetings("user:read:user meeting:write:meeting"), true);
  assert.equal(canCreateMeetings("user:read:user"), false);
});

test("the state's nonce says where the flow started", () => {
  assert.equal(startOf(nonceFor("web", "x")), "web");
  assert.equal(startOf(nonceFor("app", "x")), "app");
  assert.equal(startOf("x"), null);
  assert.equal(startOf(""), null);
});

test("status: a connection, the server-wide app, or the Connect Zoom button", () => {
  const conn = { email: "me@example.com", since: 5 };
  assert.deepEqual(zoomStatus({ oauth: true, server: false, connection: null }), { usable: false, canConnect: true, connected: null, server: false });
  assert.deepEqual(zoomStatus({ oauth: true, server: true, connection: null }), { usable: true, canConnect: true, connected: null, server: true });
  assert.deepEqual(zoomStatus({ oauth: true, server: true, connection: conn }), { usable: true, canConnect: true, connected: conn, server: false });
  assert.deepEqual(zoomStatus({ oauth: false, server: false, connection: conn }), { usable: false, canConnect: false, connected: null, server: false });
  assert.match(zoomMissing(true), /Connect Zoom/);
  assert.doesNotMatch(zoomMissing(false), /Connect Zoom/);
  assert.equal(fresh(200_000, 100_000), true);
  assert.equal(fresh(150_000, 100_000), false);
});

test("storage: save, one refresh at a time, replace, delete", async () => {
  const db = new PGlite();
  await db.exec("create table accounts (id text primary key); create function current_account() returns text language sql as $$ select 'default' $$;");
  await db.exec(ZOOM_SCHEMA.replace(/alter table[\s\S]*$/m, ""));
  await db.query(SAVE_CONNECTION_SQL, ["o@example.com", "u1", "z@example.com", "A", "R", 100, "meeting:write:meeting"]);
  const read = async () => (await db.query<Record<string, unknown>>(READ_CONNECTION_SQL, ["o@example.com"])).rows[0];
  assert.equal((await read()).zoom_email, "z@example.com");
  // Two refreshes: only the first claims; the lease lapses later.
  assert.equal((await db.query(CLAIM_REFRESH_SQL, ["o@example.com", 1000, 21000])).rows.length, 1);
  assert.equal((await db.query(CLAIM_REFRESH_SQL, ["o@example.com", 2000, 22000])).rows.length, 0);
  assert.equal((await db.query(CLAIM_REFRESH_SQL, ["o@example.com", 30000, 50000])).rows.length, 1);
  await db.query(SAVE_REFRESH_SQL, ["o@example.com", "A2", "R2", 9999, ""]);
  const after = await read();
  assert.equal(after.access_token, "A2");
  assert.equal(after.refresh_token_enc, "R2");
  assert.equal(after.scope, "meeting:write:meeting");
  assert.equal(after.lease_until, null);
  // Connecting again replaces it.
  await db.query(SAVE_CONNECTION_SQL, ["o@example.com", "u2", "y@example.com", "A3", "R3", 5, "s"]);
  assert.equal((await read()).zoom_email, "y@example.com");
  assert.equal((await db.query(DELETE_CONNECTION_SQL, ["o@example.com"])).rows.length, 1);
  assert.equal(await read(), undefined);
  await db.close();
});

test("Zoom's notices: signed with the secret token, fresh, and read for removal or the address check", () => {
  const body = JSON.stringify({ event: "app_deauthorized", payload: { user_id: "U1", client_id: "cid" } });
  const now = 1_800_000_000_000;
  const ts = String(now / 1000);
  const sig = zoomSignature("tok", ts, body);
  assert.match(sig, /^v0=[0-9a-f]{64}$/);
  assert.equal(verifyZoomNotice("tok", { signature: sig, timestamp: ts }, body, now), true);
  assert.equal(verifyZoomNotice("tok", { signature: sig, timestamp: String(now) }, body, now), false); // signed for another timestamp
  assert.equal(verifyZoomNotice("other", { signature: sig, timestamp: ts }, body, now), false);
  assert.equal(verifyZoomNotice("tok", { signature: sig, timestamp: ts }, body + " ", now), false);
  assert.equal(verifyZoomNotice("tok", { signature: sig, timestamp: ts }, body, now + 6 * 60_000), false); // too old
  assert.equal(verifyZoomNotice("", { signature: sig, timestamp: ts }, body, now), false);
  assert.equal(verifyZoomNotice("tok", { signature: null, timestamp: ts }, body, now), false);
  assert.deepEqual(readNotice(JSON.parse(body)), { kind: "removed", userId: "U1", clientId: "cid" });
  assert.deepEqual(readNotice({ event: "endpoint.url_validation", payload: { plainToken: "p" } }), { kind: "validate", plainToken: "p" });
  assert.deepEqual(readNotice({ event: "meeting.started", payload: {} }), { kind: "other", event: "meeting.started" });
  assert.equal(readNotice(null), null);
  assert.equal(readNotice({ event: "app_deauthorized", payload: {} })?.kind, "other");
  const v = urlValidation("tok", "p");
  assert.equal(v.plainToken, "p");
  assert.match(v.encryptedToken, /^[0-9a-f]{64}$/);
});

test("a removal forgets every connection of that Zoom user", async () => {
  const db = new PGlite();
  await db.exec(ZOOM_SCHEMA.replace(/alter table[\s\S]*$/m, "") + "; alter table zoom_connections add column account_id text not null default 'default';");
  await db.query(SAVE_CONNECTION_SQL, ["a@example.com", "U1", "z@example.com", "A", "R", 1, ""]);
  await db.query(SAVE_CONNECTION_SQL, ["b@example.com", "U2", "y@example.com", "A", "R", 1, ""]);
  const gone = (await db.query<{ owner_email: string }>(FORGET_ZOOM_USER_SQL, ["U1"])).rows;
  assert.deepEqual(gone.map((r) => r.owner_email), ["a@example.com"]);
  assert.equal((await db.query("select 1 from zoom_connections")).rows.length, 1);
  await db.close();
});
