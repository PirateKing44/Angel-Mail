import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from "jose";
import {
  CLAIM_PUSH_SQL,
  CLAIM_WATCH_SQL,
  DIRTY_SQL,
  ENQUEUE_SQL,
  FAIL_PUSH_SQL,
  FINISH_PUSH_SQL,
  LINKED_INBOXES_SQL,
  SAVE_WATCH_SQL,
  STOPPED_WATCH_SQL,
  WATCHED_SQL,
  WATCH_FAILED_SQL,
  backoffSeconds,
  bearer,
  parsePushBody,
  resolveGmailPush,
  seenAlready,
  tokenMatches,
  verifyPushToken,
} from "../lib/gmailpush.ts";
import { SECRETS, resolveConfig } from "../lib/config.ts";
import { migrate } from "../lib/migrations.ts";
import { DEFAULT_LIMITS } from "../lib/ratelimit.ts";

const AUD = "https://mail.example.com/api/push/gmail";
const SA = "push-invoker@example-project.iam.gserviceaccount.com";
const TOPIC = "projects/example-project/topics/gmail-push";
const URL_ = "https://mail.example.com";

// ---- The OIDC token ----

// A key pair of our own, published as a fake JWKS, standing in for Google's.
async function keys() {
  const good = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const jwk: JWK = { ...(await exportJWK(good.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  return { good, other, jwks: createLocalJWKSet({ keys: [jwk] }) };
}

type Claims = { iss?: string; aud?: string; email?: string; email_verified?: boolean; exp?: number; iat?: number };
async function sign(key: CryptoKey, claims: Claims, kid = "k1") {
  const now = Math.floor(Date.now() / 1000);
  const c = { iss: "https://accounts.google.com", aud: AUD, email: SA, email_verified: true, iat: now, exp: now + 3600, ...claims };
  return new SignJWT({ email: c.email, email_verified: c.email_verified })
    .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
    .setIssuer(c.iss)
    .setAudience(c.aud)
    .setIssuedAt(c.iat)
    .setExpirationTime(c.exp)
    .sign(key);
}

test("verifyPushToken: Google's token for our service account and audience passes; everything else is refused", async () => {
  const { good, other, jwks } = await keys();
  const want = { audience: AUD, serviceAccount: SA };
  const check = async (t: string) => verifyPushToken(t, jwks, want);

  assert.deepEqual(await check(await sign(good.privateKey, {})), { ok: true });
  // Both spellings of Google's issuer, and the address in any case.
  assert.deepEqual(await check(await sign(good.privateKey, { iss: "accounts.google.com" })), { ok: true });
  assert.deepEqual(await check(await sign(good.privateKey, { email: SA.toUpperCase() })), { ok: true });

  const refused = async (t: string, why: RegExp) => {
    const r = await check(t);
    assert.equal(r.ok, false);
    assert.match((r as { why: string }).why, why);
  };
  await refused(await sign(good.privateKey, { aud: "https://evil.example.com/api/push/gmail" }), /aud/);
  await refused(await sign(good.privateKey, { iss: "https://evil.example.com" }), /iss/);
  const past = Math.floor(Date.now() / 1000) - 7200;
  await refused(await sign(good.privateKey, { iat: past, exp: past + 600 }), /expired/);
  await refused(await sign(good.privateKey, { email: "someone-else@example-project.iam.gserviceaccount.com" }), /other service account/);
  await refused(await sign(good.privateKey, { email_verified: false }), /not verified/);
  // Signed by a key Google doesn't publish, or under a key id it doesn't have.
  await refused(await sign(other.privateKey, {}), /signature/);
  await refused(await sign(good.privateKey, {}, "k2"), /no_matching_key|jwks/);
  // Not a token, or an unsigned one.
  await refused("", /no token/);
  await refused("abc.def", /no token/);
  const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ iss: "accounts.google.com", aud: AUD, email: SA, email_verified: true, exp: 9e9, iat: 1 })).toString("base64url")}.`;
  await refused(none, /./);
});

test("verifyPushToken: a minute of clock skew either way; issued in the future or long ago is refused", async () => {
  const { good, jwks } = await keys();
  const now = Math.floor(Date.now() / 1000);
  const want = { audience: AUD, serviceAccount: SA };
  assert.equal((await verifyPushToken(await sign(good.privateKey, { iat: now + 30, exp: now + 3600 }), jwks, want)).ok, true);
  assert.equal((await verifyPushToken(await sign(good.privateKey, { iat: now - 3600, exp: now - 30 }), jwks, want)).ok, true);
  assert.equal((await verifyPushToken(await sign(good.privateKey, { iat: now - 3600, exp: now - 120 }), jwks, want)).ok, false);
  assert.equal((await verifyPushToken(await sign(good.privateKey, { iat: now + 600, exp: now + 3600 }), jwks, want)).ok, false);
  assert.equal((await verifyPushToken(await sign(good.privateKey, { iat: now - 3 * 3600, exp: now + 3600 }), jwks, want)).ok, false);
  // The clock the check runs on is the one given.
  const t = await sign(good.privateKey, {});
  assert.equal((await verifyPushToken(t, jwks, want, new Date(Date.now() + 2 * 3600_000))).ok, false);
});

test("bearer and the shared token", () => {
  assert.equal(bearer("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearer("bearer  xyz"), "xyz");
  assert.equal(bearer("Basic abc"), "");
  assert.equal(bearer(null), "");
  const t = "a".repeat(40);
  assert.equal(tokenMatches(t, t), true);
  assert.equal(tokenMatches("a".repeat(39), t), false);
  assert.equal(tokenMatches(`${"a".repeat(39)}b`, t), false);
  assert.equal(tokenMatches(t, undefined), false);
  assert.equal(tokenMatches(null, t), false);
  assert.equal(tokenMatches("", ""), false);
});

// ---- The body ----

const body = (data: unknown, extra: object = {}) =>
  JSON.stringify({ message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId: "1", publishTime: "2026-11-01T00:00:00Z", ...extra }, subscription: "projects/p/subscriptions/s" });

test("parsePushBody: only the inbox address and the historyId are read", () => {
  assert.deepEqual(parsePushBody(body({ emailAddress: "Owner@Example.com", historyId: 1234567 })), { account: "owner@example.com", historyId: "1234567" });
  assert.deepEqual(parsePushBody(body({ emailAddress: "owner@example.com", historyId: "18446744073709551615", note: "ignored", url: "https://x" })), {
    account: "owner@example.com",
    historyId: "18446744073709551615",
  });
  for (const bad of [
    "",
    "not json",
    JSON.stringify({ message: {} }),
    JSON.stringify({ message: { data: "!!!" } }),
    body("a string"),
    body({ emailAddress: "owner@example.com" }),
    body({ historyId: 5 }),
    body({ emailAddress: "not an address", historyId: 5 }),
    body({ emailAddress: "owner@example.com", historyId: "12; drop table" }),
    body({ emailAddress: "owner@example.com", historyId: -5 }),
    body({ emailAddress: "owner@example.com", historyId: 0 }),
    body({ emailAddress: "owner@example.com", historyId: "123456789012345678901" }),
    body({ emailAddress: "owner@example.com", historyId: 5, pad: "x".repeat(20_000) }),
  ]) {
    assert.equal(parsePushBody(bad), null, bad.slice(0, 80));
  }
});

test("seenAlready compares historyIds as 64-bit numbers", () => {
  assert.equal(seenAlready("100", "99"), true);
  assert.equal(seenAlready("100", "100"), true);
  assert.equal(seenAlready("99", "100"), false);
  assert.equal(seenAlready("18446744073709551615", "18446744073709551614"), true);
  assert.equal(seenAlready("9007199254740993", "9007199254740992"), true);
  assert.equal(seenAlready(null, "1"), false);
  assert.equal(seenAlready("1", null), false);
  assert.equal(seenAlready("x", "1"), false);
});

test("back-off: 30 s doubling, at most an hour", () => {
  assert.deepEqual([1, 2, 3, 4].map(backoffSeconds), [30, 60, 120, 240]);
  assert.equal(backoffSeconds(20), 3600);
  assert.equal(backoffSeconds(0), 30);
});

// ---- The settings: off unless configured ----

const READY = {
  GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "x",
  SESSION_SECRET: "a".repeat(32),
  ALLOWED_EMAILS: "owner@example.com",
  APP_URL: URL_,
};
const opts = { demo: false, gmail: true };
const keysOf = (ps: { level: string; key: string }[], level: string) => ps.filter((p) => p.level === level).map((p) => p.key);

test("push is off by default: nothing set, nothing reported, every deployment as before", () => {
  for (const env of [{}, READY, { ...READY, VERCEL: "1", VERCEL_ENV: "production" }]) {
    const { config, checks } = resolveConfig(undefined, env);
    assert.equal(config.gmailPush.on, false);
    assert.equal(config.gmailPush.topic, null);
    assert.equal(checks.filter((c) => c.key.startsWith("GMAIL_PUSH") || c.key.includes("push")).length, 0);
  }
  // The repo's own angel.config.ts leaves it off too.
  assert.equal(resolveGmailPush(undefined, READY, URL_, opts).push.on, false);
  assert.deepEqual(resolveGmailPush(undefined, READY, URL_, opts).problems, []);
  assert.ok(DEFAULT_LIMITS.push.max >= 600);
});

test("push on with a topic and OIDC; the audience is the endpoint unless set", () => {
  const { push, problems } = resolveGmailPush(undefined, { ...READY, GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SA }, URL_, opts);
  assert.deepEqual(push, { on: true, topic: TOPIC, verify: "oidc", audience: AUD, serviceAccount: SA, endpoint: AUD });
  assert.deepEqual(keysOf(problems, "error"), []);
  assert.equal(keysOf(problems, "info").length, 1);
  const set = resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SA, GMAIL_PUSH_AUDIENCE: "https://push.example.com/x" }, URL_, opts).push;
  assert.equal(set.audience, "https://push.example.com/x");
});

test("push in token mode needs GMAIL_PUSH_TOKEN, 32+ URL-safe characters, from env only", () => {
  const token = "0123456789abcdef0123456789abcdef";
  const on = resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_TOKEN: token }, URL_, opts).push;
  assert.equal(on.on, true);
  assert.equal(on.verify, "token");
  assert.equal(on.serviceAccount, null);
  assert.deepEqual(keysOf(resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_VERIFY: "token" }, URL_, opts).problems, "error"), ["GMAIL_PUSH_TOKEN"]);
  assert.deepEqual(keysOf(resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_TOKEN: "short" }, URL_, opts).problems, "error"), ["GMAIL_PUSH_TOKEN"]);
  assert.deepEqual(keysOf(resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_TOKEN: `${token}/?&` }, URL_, opts).problems, "error"), ["GMAIL_PUSH_TOKEN"]);
  // Both set: OIDC wins unless GMAIL_PUSH_VERIFY says token.
  assert.equal(resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_TOKEN: token, GMAIL_PUSH_SERVICE_ACCOUNT: SA }, URL_, opts).push.verify, "oidc");
  assert.equal(resolveGmailPush(undefined, { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_TOKEN: token, GMAIL_PUSH_SERVICE_ACCOUNT: SA, GMAIL_PUSH_VERIFY: "token" }, URL_, opts).push.verify, "token");
  // The token is a secret: redacted from logs, refused in the config file.
  assert.ok((SECRETS as readonly string[]).includes("GMAIL_PUSH_TOKEN"));
  const { checks } = resolveConfig({ providers: { gmail: { push: { topic: TOPIC, token } } } }, READY);
  assert.ok(keysOf(checks, "error").includes("providers.gmail.push.token"));
});

test("push set up halfway stays off and says why", () => {
  const off = (env: Record<string, string>, key: string) => {
    const r = resolveGmailPush(undefined, env, URL_, opts);
    assert.equal(r.push.on, false, JSON.stringify(env));
    assert.deepEqual(keysOf(r.problems, "error"), [key], JSON.stringify(env));
  };
  off({ GMAIL_PUSH_SERVICE_ACCOUNT: SA }, "GMAIL_PUSH_TOPIC");
  off({ GMAIL_PUSH_TOPIC: "gmail-push" }, "GMAIL_PUSH_TOPIC");
  off({ GMAIL_PUSH_TOPIC: TOPIC }, "GMAIL_PUSH_SERVICE_ACCOUNT");
  off({ GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_VERIFY: "oidc" }, "GMAIL_PUSH_SERVICE_ACCOUNT");
  off({ GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_VERIFY: "maybe", GMAIL_PUSH_SERVICE_ACCOUNT: SA }, "GMAIL_PUSH_VERIFY");
  off({ GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: "nobody" }, "GMAIL_PUSH_SERVICE_ACCOUNT");
  off({ GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SA, GMAIL_PUSH_AUDIENCE: "ftp://x" }, "GMAIL_PUSH_AUDIENCE");
  // The demo never pushes (N9), and Gmail switched off switches push off.
  const env = { GMAIL_PUSH_TOPIC: TOPIC, GMAIL_PUSH_SERVICE_ACCOUNT: SA };
  assert.equal(resolveGmailPush(undefined, env, URL_, { demo: true, gmail: true }).push.on, false);
  assert.equal(resolveGmailPush(undefined, env, URL_, { demo: false, gmail: false }).push.on, false);
  // Not https: on, with a warning (Pub/Sub can't reach it).
  const local = resolveGmailPush(undefined, env, "http://localhost:3400", opts);
  assert.equal(local.push.on, true);
  assert.equal(keysOf(local.problems, "warn").length, 1);
});

test("angel.config.ts providers.gmail: true, false, or an object with push; the file wins over env", () => {
  const ready = { ...READY, GMAIL_PUSH_SERVICE_ACCOUNT: SA };
  const r = resolveConfig({ providers: { gmail: { push: { topic: TOPIC } } } }, ready);
  assert.equal(r.config.providers.gmail, true);
  assert.equal(r.config.gmailPush.on, true);
  assert.equal(r.config.gmailPush.topic, TOPIC);
  assert.deepEqual(keysOf(r.checks, "warn"), []);
  const fileWins = resolveConfig({ providers: { gmail: { push: { topic: TOPIC } } } }, { ...ready, GMAIL_PUSH_TOPIC: "projects/other-project/topics/t1" });
  assert.equal(fileWins.config.gmailPush.topic, TOPIC);
  const off = resolveConfig({ providers: { gmail: { on: false, push: { topic: TOPIC } } } }, ready);
  assert.equal(off.config.providers.gmail, false);
  assert.equal(off.config.gmailPush.on, false);
  const typo = resolveConfig({ providers: { gmail: { push: { topik: TOPIC } } } }, READY);
  assert.ok(keysOf(typo.checks, "warn").includes("providers.gmail.push.topik"));
  assert.equal(resolveConfig({ providers: { gmail: true } }, READY).config.gmailPush.on, false);
});

// ---- The queue (PGlite) ----

async function db() {
  const pg = new PGlite();
  await migrate(pg);
  return pg;
}
const rows = async <T>(pg: PGlite, sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
type Row = { since_history_id: string | null; latest_history_id: string | null; pushes: number; dirty_at: Date | null; claimed_by: string | null; error: string | null };
const row = async (pg: PGlite, a = "a@example.com") => (await rows<Row>(pg, "select * from push_queue where account_email = $1", [a]))[0];

test("coalescing: many pushes for one inbox are one dirty row, from the earliest historyId to the latest", async () => {
  const pg = await db();
  for (const h of ["500", "498", "9007199254740993", "499"]) await rows(pg, ENQUEUE_SQL, ["a@example.com", h]);
  await rows(pg, ENQUEUE_SQL, ["b@example.com", "7"]);
  const a = await row(pg);
  assert.equal(a.since_history_id, "498");
  assert.equal(a.latest_history_id, "9007199254740993");
  assert.equal(a.pushes, 4);
  assert.ok(a.dirty_at);
  assert.equal(Number((await rows<{ n: number }>(pg, "select count(*)::int as n from push_queue"))[0].n), 2);
  assert.deepEqual((await rows<{ account_email: string }>(pg, DIRTY_SQL, [10])).map((r) => r.account_email), ["a@example.com", "b@example.com"]);
  // Processed and clean: the next push starts a new range.
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w1"])).length, 1);
  assert.deepEqual(await rows(pg, FINISH_PUSH_SQL, ["a@example.com", "w1"]), [{ dirty: false }]);
  const clean = await row(pg);
  assert.equal(clean.dirty_at, null);
  assert.equal(clean.pushes, 0);
  await rows(pg, ENQUEUE_SQL, ["a@example.com", "600"]);
  const again = await row(pg);
  assert.deepEqual([again.since_history_id, again.latest_history_id, again.pushes], ["600", "9007199254740993", 1]);
  await pg.close();
});

test("claim races: one claimer per inbox, whoever else asks gets nothing; a claim that went quiet is taken over", async () => {
  const pg = await db();
  await rows(pg, ENQUEUE_SQL, ["a@example.com", "10"]);
  const won = await Promise.all(["w1", "w2", "w3", "w4", "w5"].map((w) => rows(pg, CLAIM_PUSH_SQL, ["a@example.com", w])));
  assert.equal(won.filter((r) => r.length).length, 1);
  // A clean inbox can't be claimed at all.
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["nobody@example.com", "w1"])).length, 0);
  // Only the holder may finish.
  const holder = (await row(pg)).claimed_by!;
  assert.equal((await rows(pg, FINISH_PUSH_SQL, ["a@example.com", holder === "w1" ? "w2" : "w1"])).length, 0);
  // The holder died: after the claim window someone else takes it.
  await rows(pg, "update push_queue set claimed_at = now() - interval '6 minutes'");
  const taken = await Promise.all(["w6", "w7"].map((w) => rows(pg, CLAIM_PUSH_SQL, ["a@example.com", w])));
  assert.equal(taken.filter((r) => r.length).length, 1);
  assert.equal((taken.find((r) => r.length)![0] as { tries: number }).tries, 2);
  await pg.close();
});

test("a push that comes in while the inbox is being read keeps it dirty for the next run", async () => {
  const pg = await db();
  await rows(pg, ENQUEUE_SQL, ["a@example.com", "10"]);
  await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w1"]);
  await rows(pg, ENQUEUE_SQL, ["a@example.com", "11"]);
  // Not claimable while held, even though it's dirty.
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w2"])).length, 0);
  assert.deepEqual(await rows(pg, FINISH_PUSH_SQL, ["a@example.com", "w1"]), [{ dirty: true }]);
  const r = await row(pg);
  assert.ok(r.dirty_at);
  assert.equal(r.claimed_by, null);
  assert.equal(r.pushes, 2);
  // The next run takes it and leaves it clean.
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w2"])).length, 1);
  assert.deepEqual(await rows(pg, FINISH_PUSH_SQL, ["a@example.com", "w2"]), [{ dirty: false }]);
  await pg.close();
});

test("a failed run stays dirty and waits out the back-off", async () => {
  const pg = await db();
  await rows(pg, ENQUEUE_SQL, ["a@example.com", "10"]);
  await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w1"]);
  await rows(pg, FAIL_PUSH_SQL, ["a@example.com", "w1", "Gmail: boom"]);
  const r = await row(pg);
  assert.ok(r.dirty_at);
  assert.equal(r.error, "Gmail: boom");
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w2"])).length, 0);
  assert.equal((await rows(pg, DIRTY_SQL, [10])).length, 0);
  const wait = (await rows<{ s: number }>(pg, "select extract(epoch from not_before - now())::int as s from push_queue"))[0].s;
  assert.ok(wait > 20 && wait <= 30, String(wait));
  await rows(pg, "update push_queue set not_before = now() - interval '1 second'");
  assert.equal((await rows(pg, CLAIM_PUSH_SQL, ["a@example.com", "w2"])).length, 1);
  await rows(pg, FINISH_PUSH_SQL, ["a@example.com", "w2"]);
  assert.equal((await row(pg)).error, null);
  await pg.close();
});

// ---- Watches (PGlite) ----

test("watch renewal: due when new, renewed over 20 h ago, expiring within 2 days, on another topic, stopped or failed", async () => {
  const pg = await db();
  const claim = async (topic = TOPIC) => (await rows(pg, CLAIM_WATCH_SQL, ["a@example.com", topic])).length === 1;
  const saved = async (expiresInH = 7 * 24) => {
    await rows(pg, SAVE_WATCH_SQL, ["a@example.com", TOPIC, "4242", Date.now() + expiresInH * 3600_000]);
  };
  // New: due, and claimed by one caller only.
  const both = await Promise.all([rows(pg, CLAIM_WATCH_SQL, ["a@example.com", TOPIC]), rows(pg, CLAIM_WATCH_SQL, ["a@example.com", TOPIC])]);
  assert.equal(both.filter((r) => r.length).length, 1);
  await saved();
  const w = (await rows<{ history_id: string; expires_at: Date; claimed_at: Date | null }>(pg, "select * from gmail_watches"))[0];
  assert.equal(w.history_id, "4242");
  assert.equal(w.claimed_at, null);
  assert.ok(Math.abs(w.expires_at.getTime() - (Date.now() + 7 * 86400_000)) < 5000);
  assert.equal((await rows(pg, WATCHED_SQL, ["a@example.com"])).length, 1);

  // Just renewed: not due.
  assert.equal(await claim(), false);
  // 19 h later: still not; 21 h later: due (the daily task always finds it due).
  await rows(pg, "update gmail_watches set renewed_at = now() - interval '19 hours'");
  assert.equal(await claim(), false);
  await rows(pg, "update gmail_watches set renewed_at = now() - interval '21 hours'");
  assert.equal(await claim(), true);
  // Someone holds the claim: not again until it lapses.
  assert.equal(await claim(), false);
  await saved();

  // Expiring within 48 h, renewed or not.
  await saved(40);
  assert.equal(await claim(), true);
  await saved();
  // Another topic.
  assert.equal(await claim("projects/example-project/topics/other"), true);
  await saved();
  // Failed: the claim is let go, and it is due again.
  await rows(pg, "update gmail_watches set renewed_at = now() - interval '21 hours'");
  assert.equal(await claim(), true);
  await rows(pg, WATCH_FAILED_SQL, ["a@example.com", "Gmail: no"]);
  assert.equal(await claim(), true);
  await saved();
  // Stopped: not watched, and due for a new watch.
  await rows(pg, STOPPED_WATCH_SQL, ["a@example.com"]);
  assert.equal((await rows(pg, WATCHED_SQL, ["a@example.com"])).length, 0);
  assert.equal(await claim(), true);
  await pg.close();
});

test("the inboxes to watch: owners' own inboxes and linked ones, not inboxes nobody links", async () => {
  const pg = await db();
  for (const e of ["owner@example.com", "linked@example.com", "orphan@example.com", "notyet@example.com"]) {
    await rows(pg, "insert into google_accounts (email, refresh_token_enc) values ($1, 'x')", [e]);
  }
  await rows(pg, "insert into account_links (owner_email, account_email) values ('owner@example.com', 'linked@example.com')");
  const got = (await rows<{ email: string }>(pg, LINKED_INBOXES_SQL, [["owner@example.com", "notyet@example.com"]])).map((r) => r.email);
  assert.deepEqual(got, ["linked@example.com", "notyet@example.com", "owner@example.com"]);
  await pg.close();
});
