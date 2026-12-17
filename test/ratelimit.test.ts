import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DEFAULT_LIMITS, HIT_SQL, LIMIT_NAMES, PURGE_SQL, bucketOf, clientIp, resolveLimits, retryAfter, tooMany, windowStart } from "../lib/ratelimit.ts";
import { MIGRATIONS } from "../lib/migrations.ts";
import { resolveConfig } from "../lib/config.ts";

async function db() {
  const pg = new PGlite();
  await pg.exec(MIGRATIONS.find((m) => m.name === "rate_limits")!.sql);
  const hit = (bucket: string, now: number, max: number, seconds = 60) =>
    pg.query<{ hits: number }>(HIT_SQL, [bucket, windowStart(now, seconds), max]).then((r) => r.rows.length > 0);
  return { pg, hit };
}

test("windows are aligned, and Retry-After is the time left in this one", () => {
  assert.equal(windowStart(125_000, 60), 120_000);
  assert.equal(retryAfter(125_000, 60), 55);
  assert.equal(retryAfter(179_999, 60), 1);
  assert.equal(retryAfter(120_000, 3600), 3480);
});

test("buckets are hashed: no IP or address is stored, and limits don't share a count", () => {
  const b = bucketOf("mcp", "203.0.113.9");
  assert.match(b, /^mcp:[0-9a-f]{32}$/);
  assert.ok(!b.includes("203"));
  assert.notEqual(bucketOf("mcp", "x"), bucketOf("jobs", "x"));
  assert.equal(bucketOf("send", "Owner@Example.com"), bucketOf("send", "owner@example.com"));
});

test("clientIp: headers count only on Vercel or behind a proxy the operator named (C15)", () => {
  const vercel = { VERCEL: "1" };
  assert.equal(clientIp(new Headers({ "x-real-ip": "198.51.100.1", "x-forwarded-for": "10.0.0.1" }), vercel), "198.51.100.1");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.2, 10.0.0.1" }), vercel), "198.51.100.2");
  assert.equal(clientIp(new Headers(), vercel), "local");
  // Anywhere else a client can type any header it likes: changing it never gets a fresh bucket.
  for (const ip of ["198.51.100.1", "198.51.100.2"]) assert.equal(clientIp(new Headers({ "x-real-ip": ip, "x-forwarded-for": ip }), {}), "local");
  // One proxy in front: what it saw is the last entry, whatever the client put before it.
  const one = { SM_TRUSTED_PROXY_HOPS: "1" };
  assert.equal(clientIp(new Headers({ "x-real-ip": "1.2.3.4", "x-forwarded-for": "6.6.6.6, 198.51.100.3" }), one), "198.51.100.3");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 198.51.100.3, 10.0.0.1" }), { SM_TRUSTED_PROXY_HOPS: "2" }), "198.51.100.3");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.3" }), { SM_TRUSTED_PROXY_HOPS: "2" }), "local");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.3" }), { SM_TRUSTED_PROXY_HOPS: "many" }), "local");
});

test("one conditional upsert: allowed up to the limit, refused after, a new window starts over", async () => {
  const { hit } = await db();
  const t = 60_000 * 1000;
  const got = [];
  for (let i = 0; i < 5; i++) got.push(await hit("b", t + i, 3));
  assert.deepEqual(got, [true, true, true, false, false]);
  assert.equal(await hit("other", t, 3), true);
  assert.equal(await hit("b", t + 60_000, 3), true);
});

test("many requests at once never get past the limit (N8)", async () => {
  const { hit, pg } = await db();
  const t = 60_000 * 2000;
  const results = await Promise.all(Array.from({ length: 40 }, () => hit("race", t, 10)));
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal((await pg.query<{ hits: number }>("select hits from rate_limits where bucket = 'race'")).rows[0].hits, 10);
});

test("old windows are purged", async () => {
  const { hit, pg } = await db();
  await hit("old", 60_000, 5);
  await hit("new", 60_000 * 5000, 5);
  await pg.query(PURGE_SQL, [60_000 * 4000]);
  assert.deepEqual((await pg.query<{ bucket: string }>("select bucket from rate_limits")).rows.map((r) => r.bucket), ["new"]);
});

test("limits from angel.config.ts: defaults, off, replaced, and bad values reported", () => {
  assert.deepEqual(resolveLimits(undefined).limits, DEFAULT_LIMITS);
  assert.ok(LIMIT_NAMES.every((n) => resolveLimits(false).limits[n] === null));
  const r = resolveLimits({ mcp: { max: 10, seconds: 30 }, pixel: false, send: { max: 0, seconds: 60 }, draft: "lots" });
  assert.deepEqual(r.limits.mcp, { max: 10, seconds: 30 });
  assert.equal(r.limits.pixel, null);
  assert.deepEqual(r.limits.send, DEFAULT_LIMITS.send);
  assert.deepEqual(r.limits.draft, DEFAULT_LIMITS.draft);
  assert.deepEqual(r.problems.map((p) => p.key), ["limits.send", "limits.draft"]);
  assert.match(resolveLimits(7).problems[0].message, /should be false or an object/);
});

test("the config carries the limits, and an unknown limit is reported", () => {
  const { config, checks } = resolveConfig({ limits: { mcp: { max: 5, seconds: 60 }, nope: false } }, {});
  assert.deepEqual(config.limits.mcp, { max: 5, seconds: 60 });
  assert.deepEqual(config.limits.send, DEFAULT_LIMITS.send);
  assert.ok(checks.some((c) => c.key === "limits.nope"));
  assert.deepEqual(resolveConfig(undefined, {}).config.limits, DEFAULT_LIMITS);
});

test("defaults are generous enough that one person never meets them", () => {
  assert.ok(DEFAULT_LIMITS.send.max >= 100 && DEFAULT_LIMITS.send.seconds === 3600);
  assert.ok(DEFAULT_LIMITS.mcp.max / DEFAULT_LIMITS.mcp.seconds >= 5);
  assert.match(tooMany("send", 3480), /58 min/);
  assert.match(tooMany("mcp", 12), /12 s/);
});
