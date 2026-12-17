import "server-only";
import { q } from "./db.ts";
import { config, isDemoEnv } from "./config.ts";
import { demoLimit, publicDemo } from "./publicdemo.ts";
import { HttpError } from "./auth.ts";
import { log } from "./log.ts";
import { asSystem } from "./scope.ts";
import { HIT_SQL, KEEP_SECONDS, PURGE_SQL, bucketOf, clientIp, retryAfter, tooMany, windowStart, type LimitName } from "./ratelimit.ts";

// Runs the rate limits of lib/ratelimit.ts. A database that can't be reached lets the request through
// (the route then fails on its own, or works): a limit must never be what takes the app down.

// Seconds to wait when `who` is over limit `name`, else 0. Counts this request.
export async function hit(name: LimitName, who: string, now = Date.now()): Promise<number> {
  // The public demo holds every per-IP limit to its own caps (lib/publicdemo.ts).
  const limit = demoLimit(name, config().limits[name], publicDemo(process.env, isDemoEnv(process.env)).on);
  if (!limit) return 0;
  try {
    // The counters belong to no account (lib/datamap.ts system).
    const rows = await asSystem("rate limit", () => q(HIT_SQL, [bucketOf(name, who), windowStart(now, limit.seconds), limit.max]));
    // Now and then, drop windows long gone (one statement, indexed).
    if (Math.random() < 0.005) await asSystem("rate limit", () => q(PURGE_SQL, [now - KEEP_SECONDS * 1000]));
    if (rows.length) return 0;
    const wait = retryAfter(now, limit.seconds);
    log.warn("rate limited", { limit: name, retryAfter: wait });
    return wait;
  } catch (e) {
    log.error("rate limit unavailable", e, { limit: name });
    return 0;
  }
}

// For routes that answer through apiError: throws a 429 with Retry-After.
export async function rateLimit(name: LimitName, who: string): Promise<void> {
  const wait = await hit(name, who);
  if (wait) throw new HttpError(429, tooMany(name, wait), wait);
}

// For routes that build their own answer: the 429 to return, or null to carry on. Per IP unless
// `who` is given.
export async function limited(name: LimitName, req: Request, who?: string, headers: Record<string, string> = {}): Promise<Response | null> {
  const wait = await hit(name, who ?? clientIp(req.headers));
  if (!wait) return null;
  return Response.json({ error: tooMany(name, wait) }, { status: 429, headers: { ...headers, "retry-after": String(wait), "cache-control": "no-store" } });
}

// Per IP, throwing (apiError answers it).
export const rateLimitIp = (name: LimitName, req: Request) => rateLimit(name, clientIp(req.headers));
