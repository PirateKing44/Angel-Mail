// Rate limits (docs/OPEN-SOURCE-PLAN.md 5.4, roadmap F.8), kept in the database so they hold on
// serverless without another service. A fixed window per bucket (a limit's name plus who is asking: an
// IP for public routes, the owner for the expensive owner routes), counted with one conditional
// upsert (N8): the row's count goes up only while it is under the limit, and a refused request gets no
// row back. Buckets are hashed, so no IP is stored. Limits are generous (the owner should never notice)
// and can be changed or switched off in angel.config.ts `limits`. Pure and tested
// (test/ratelimit.test.ts); lib/limiter.ts runs it.
import { createHash } from "node:crypto";

export const LIMIT_NAMES = ["mcp", "jobs", "auth", "pixel", "click", "health", "push", "send", "draft", "account", "edition", "forever"] as const;
export type LimitName = (typeof LIMIT_NAMES)[number];
export type Limit = { max: number; seconds: number };
export type Limits = Record<LimitName, Limit | null>;

// What each limit covers, and its default. Per IP: mcp, jobs, auth, pixel, click, health, push, edition.
// Per owner: send, draft, account, forever.
export const DEFAULT_LIMITS: Record<LimitName, Limit> = {
  mcp: { max: 600, seconds: 60 }, // /mcp
  jobs: { max: 300, seconds: 60 }, // /api/jobs/* (workers' long waits, heartbeats, results; the client's wait)
  auth: { max: 120, seconds: 60 }, // /api/auth/*, /oauth/* (sign-in, MCP clients' sign-in and refresh)
  pixel: { max: 600, seconds: 60 }, // /t/[file] (opens come through mail providers' image proxies)
  click: { max: 300, seconds: 60 }, // /c/[id]/[i]
  health: { max: 120, seconds: 60 }, // /api/health
  push: { max: 1200, seconds: 60 }, // /api/push/gmail (Pub/Sub pushes come from a few Google addresses) and Zoom's notices, /api/zoom/deauthorize
  send: { max: 300, seconds: 3600 }, // sending (the composer and approving an agent's email)
  draft: { max: 120, seconds: 3600 }, // Draft for me
  account: { max: 20, seconds: 3600 }, // export my data, delete my account
  edition: { max: 300, seconds: 60 }, // /api/edition/* (the edition's own routes; the cloud's billing webhook)
  forever: { max: 600, seconds: 3600 }, // deleting forever: Shred, Delete forever, Empty Trash, Free up space, a rule's Run now
};

// How long the rows are kept after their window: none is longer than an hour.
export const KEEP_SECONDS = 24 * 3600;

// The table is migration 2 in lib/migrations.ts: rate_limits (bucket, window_start ms, hits).

// One hit: a new bucket or a new window starts at 1; the same window counts up only while under the
// limit. No row back: refused. $1 bucket, $2 window start (ms), $3 max.
export const HIT_SQL = `insert into rate_limits as r (bucket, window_start, hits) values ($1, $2, 1)
  on conflict (bucket) do update set
    hits = case when r.window_start = excluded.window_start then r.hits + 1 else 1 end,
    window_start = excluded.window_start
  where r.window_start <> excluded.window_start or r.hits < $3
  returning hits`;

// Old windows. $1 the oldest window start (ms) to keep.
export const PURGE_SQL = `delete from rate_limits where window_start < $1`;

// Windows are aligned to the epoch, so the time left is known without reading the row.
export const windowStart = (now: number, seconds: number) => Math.floor(now / (seconds * 1000)) * seconds * 1000;
export const retryAfter = (now: number, seconds: number) => Math.max(1, Math.ceil((windowStart(now, seconds) + seconds * 1000 - now) / 1000));

export function bucketOf(name: LimitName, who: string): string {
  return `${name}:${createHash("sha256").update(`sterling-mail-rate:${name}:${who.toLowerCase()}`).digest("hex").slice(0, 32)}`;
}

// Who is asking, for the per-IP limits. A header only says who is asking when something in front of the
// app wrote it, so they count only on Vercel (which sets x-real-ip itself) or behind a proxy the operator
// named: SM_TRUSTED_PROXY_HOPS is how many proxies stand in front, and the address is the one the
// outermost of them saw, counted from the right of x-forwarded-for. Anything else a client could have
// typed (C15); then everyone shares one bucket, which still limits.
export function clientIp(h: Pick<Headers, "get">, env: Record<string, string | undefined> = process.env): string {
  if (env.VERCEL) {
    const real = (h.get("x-real-ip") || "").trim();
    if (real) return real;
    return (h.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
  }
  const hops = Math.floor(Number(env.SM_TRUSTED_PROXY_HOPS) || 0);
  if (hops < 1) return "local";
  const seen = (h.get("x-forwarded-for") || "").split(",").map((x) => x.trim()).filter(Boolean);
  return seen[seen.length - hops] || "local";
}

type Problem = { key: string; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// angel.config.ts `limits`: `false` switches every limit off; per limit, `false` switches it off or
// { max, seconds } replaces it. A bad value keeps the default and is reported.
export function resolveLimits(raw: unknown): { limits: Limits; problems: Problem[] } {
  const limits = { ...DEFAULT_LIMITS } as Limits;
  const problems: Problem[] = [];
  if (raw === undefined) return { limits, problems };
  if (raw === false) {
    for (const n of LIMIT_NAMES) limits[n] = null;
    return { limits, problems };
  }
  if (!isRecord(raw)) {
    problems.push({ key: "limits", message: "limits in angel.config.ts should be false or an object of limits; using the defaults." });
    return { limits, problems };
  }
  for (const n of LIMIT_NAMES) {
    const v = raw[n];
    if (v === undefined) continue;
    if (v === false) {
      limits[n] = null;
      continue;
    }
    const ok = isRecord(v) && Number.isInteger(v.max) && (v.max as number) >= 1 && Number.isInteger(v.seconds) && (v.seconds as number) >= 1 && (v.seconds as number) <= 86400;
    if (ok) limits[n] = { max: v.max as number, seconds: v.seconds as number };
    else problems.push({ key: `limits.${n}`, message: `limits.${n} should be false or { max, seconds } (whole numbers, seconds up to 86400); using ${DEFAULT_LIMITS[n].max} per ${DEFAULT_LIMITS[n].seconds} s.` });
  }
  return { limits, problems };
}

export const tooMany = (name: LimitName, wait: number) =>
  `Too many requests (${name}). Try again in ${wait < 90 ? `${wait} s` : `${Math.ceil(wait / 60)} min`}.`;
