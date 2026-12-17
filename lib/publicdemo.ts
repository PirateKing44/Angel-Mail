// The public demo (growth feature 1, 2026-11-01): the demo mailbox (lib/demo.ts, N9) hosted where
// anyone can open it without signing in. Pure and shared with the client; tested in
// test/publicdemo.test.ts. lib/publicdemoserver.ts runs the reset and the refusals.
//
// Switched on with DEMO_PUBLIC=1 on a server that runs the demo (lib/config.ts isDemoEnv: DEMO_MODE=1,
// and on Vercel only a preview deployment). Everyone who opens it is the same made-up owner, so:
// - the demo starts over on a schedule (DEMO_RESET_MINUTES, default 30): the made-up mailbox and every
//   row the visitors left (drafts, snippets, signatures, tokens, proposals), so nobody leaves things
//   for the next visitor for long;
// - nothing reaches outside services: no AI keys can be saved and env keys don't count, no files can
//   be uploaded, the server fetches no outside page or file; mail only ever goes to the made-up
//   mailbox (lib/demo.ts), as in every demo;
// - the agent endpoints stay demo-only (they only ever see the made-up mailbox) and get tighter per-IP
//   limits; DEMO_PUBLIC_MCP=0 switches /mcp off altogether;
// - a banner says it is the demo, with links to the source and to sign-up (DEMO_REPO_URL,
//   DEMO_SIGNUP_URL).

import type { Limit, LimitName, Limits } from "./ratelimit.ts";

type Env = Record<string, string | undefined>;

export const DEFAULT_RESET_MINUTES = 30;
export const DEFAULT_REPO_URL = "https://github.com/PirateKing44/Angel-Mail";

export type PublicDemo = {
  on: boolean;
  resetMinutes: number;
  repoUrl: string;
  signUpUrl: string | null;
  mcp: boolean;
};

// Only https addresses (or a path on this server for sign-up) go in the banner.
function link(raw: string | undefined, path: boolean): string | null {
  const v = (raw || "").trim();
  if (!v) return null;
  if (path && v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

// `demo`: this server runs the demo mailbox (isDemoEnv). DEMO_PUBLIC means nothing anywhere else.
export function publicDemo(env: Env, demo: boolean): PublicDemo {
  const on = demo && env.DEMO_PUBLIC === "1";
  const n = Number((env.DEMO_RESET_MINUTES || "").trim());
  const resetMinutes = Number.isInteger(n) && n >= 5 && n <= 24 * 60 ? n : DEFAULT_RESET_MINUTES;
  return {
    on,
    resetMinutes,
    repoUrl: link(env.DEMO_REPO_URL, false) || DEFAULT_REPO_URL,
    signUpUrl: link(env.DEMO_SIGNUP_URL, true),
    mcp: env.DEMO_PUBLIC_MCP !== "0",
  };
}

// The reset slot a moment falls in (UTC, aligned to the epoch, so every server agrees), and when the
// next one starts.
export const resetSlot = (now: number, minutes: number) => Math.floor(now / (minutes * 60_000)) * minutes * 60_000;
export const nextReset = (now: number, minutes: number) => resetSlot(now, minutes) + minutes * 60_000;

// "Starts over in 12 min".
export function resetNote(now: number, minutes: number): string {
  const left = Math.max(1, Math.ceil((nextReset(now, minutes) - now) / 60_000));
  return `Starts over in ${left} min`;
}

// What the public demo refuses, in words the visitor sees.
export const PUBLIC_DEMO_OFF = {
  aiKeys: "The public demo doesn't keep AI keys: other visitors would use yours. Run your own copy to connect a model.",
  uploads: "Attachments are off in the public demo. Run your own copy to attach files.",
  fetch: "The public demo doesn't fetch outside pages or files.",
  mcp: "The agent endpoint is off on this public demo.",
} as const;

// Tighter per-IP limits for the public demo: a limit can't be switched off there, and each is at most
// this (lib/limiter.ts applies it). The per-owner limits stay as configured: every visitor is the same
// made-up owner, so a low one would let one visitor lock everyone out.
export const PUBLIC_DEMO_LIMITS: Partial<Record<LimitName, Limit>> = {
  mcp: { max: 60, seconds: 60 },
  jobs: { max: 60, seconds: 60 },
  auth: { max: 30, seconds: 60 },
  edition: { max: 60, seconds: 60 },
  click: { max: 60, seconds: 60 },
  pixel: { max: 120, seconds: 60 },
};

export function demoLimit(name: LimitName, configured: Limits[LimitName], on: boolean): Limit | null {
  const cap = on ? PUBLIC_DEMO_LIMITS[name] : undefined;
  if (!cap) return configured;
  if (!configured) return cap;
  // The stricter of the two: fewer hits per second.
  return configured.max / configured.seconds <= cap.max / cap.seconds ? configured : cap;
}

// Keys a public demo should not have: they are ignored there (no AI keys count, no Google sign-in),
// but they don't belong on a server strangers use. Names only, never values.
export const PUBLIC_DEMO_UNWANTED = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_CLIENT_SECRET", "ZOOM_CLIENT_SECRET", "ZOOM_OAUTH_CLIENT_SECRET", "ZOOM_WEBHOOK_SECRET_TOKEN", "STRIPE_SECRET_KEY", "ALERT_WEBHOOK_URL", "GATEWAY_ANTHROPIC_KEY", "GATEWAY_OPENAI_KEY"];

export function publicDemoChecks(env: Env, demo: boolean): { level: "info" | "warn" | "error"; key: string; message: string }[] {
  if (env.DEMO_PUBLIC !== "1") return [];
  if (!demo) return [{ level: "warn", key: "DEMO_PUBLIC", message: "DEMO_PUBLIC=1 does nothing here: this server doesn't run the demo mailbox (DEMO_MODE=1; on Vercel only on a preview deployment)." }];
  const p = publicDemo(env, demo);
  const out: { level: "info" | "warn" | "error"; key: string; message: string }[] = [
    { level: "info", key: "DEMO_PUBLIC", message: `Public demo: starts over every ${p.resetMinutes} min; AI keys, uploads and outside fetches off; /mcp ${p.mcp ? "on, demo mailbox only, 60 a minute per address" : "off"}.` },
  ];
  const set = PUBLIC_DEMO_UNWANTED.filter((k) => env[k]?.trim());
  if (set.length) out.push({ level: "warn", key: "DEMO_PUBLIC", message: `A public demo shouldn't hold ${set.join(", ")}: remove them from this deployment's env.` });
  return out;
}
