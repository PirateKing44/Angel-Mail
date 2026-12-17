import type { NextConfig } from "next";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// The commit this build came from, for /api/health (lib/health.ts versionOf). Empty without git (a
// `vercel deploy` from the CLI uploads no .git; Vercel then has VERCEL_GIT_COMMIT_SHA only for git deploys).
function buildSha(): string {
  try {
    return execSync("git rev-parse --short=12 HEAD", { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
}

// The edition module (lib/edition.ts, lib/editionserver.ts): the private cloud package when cloud/ is
// in this copy, else the no-op, so the public core builds without it. SM_CORE_ONLY=1 builds the core
// alone even here (npm run build:core). Bundled statically either way; which edition runs is
// angel.config.ts `edition`.
const EDITION_MODULE = process.env.SM_CORE_ONLY !== "1" && existsSync(join(import.meta.dirname, "cloud", "index.ts")) ? "./cloud/index.ts" : "./lib/edition-none.ts";

// The settings file (lib/config.ts): angel.config.ts, or sterling.config.ts in a copy that still has
// only the name from before N.1c (docs/RENAME-INTERNAL.md). `#config` is package.json "imports"
// (angel.config.ts), which Node's test runner reads (lib/config-module.d.ts types it); the alias here also
// covers the old name.
const here = (f: string) => existsSync(join(import.meta.dirname, f));
const CONFIG_FILE = !here("angel.config.ts") && here("sterling.config.ts") ? "./sterling.config.ts" : "./angel.config.ts";
if (here("angel.config.ts") && here("sterling.config.ts"))
  console.warn("Both angel.config.ts and sterling.config.ts are here: angel.config.ts is used. Move your settings into it and delete sterling.config.ts.");

const config: NextConfig = {
  env: { SM_BUILD_SHA: process.env.SM_BUILD_SHA || buildSha() },
  // The Docker image (Dockerfile) sets SM_STANDALONE=1 to get a self-contained server in
  // .next/standalone. Every other build (Vercel, npm run build) is the same as before.
  ...(process.env.SM_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  // Keep Next from treating a parent folder (LocalProjects) as the workspace root.
  turbopack: { root: import.meta.dirname, resolveAlias: { "@angelmail/edition": EDITION_MODULE, "#config": CONFIG_FILE } },
  // `next dev` would otherwise append its own agent-rules block to AGENTS.md on every run; AGENTS.md
  // is ours and every worktree's dev server would dirty it.
  agentRules: false,
  outputFileTracingRoot: import.meta.dirname,
  serverExternalPackages: ["@electric-sql/pglite", "@sparticuz/chromium", "puppeteer-core"],
  // The headless Chromium for unsubscribe pages ships as brotli files the tracer can't see.
  outputFileTracingIncludes: {
    "/api/unsubscribe": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/cron/unsubscribes": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  poweredByHeader: false,
  // Every response: never inside another site's frame (clickjacking), never guessed to be another type,
  // and no plugins or base address from injected HTML. Attachments are the owner's files shown in a
  // frame of ours (some browsers' PDF viewers count as plugins), so they get all but that. The OAuth
  // consent screen can't be framed at all, not even by us. Later entries win.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "x-frame-options", value: "SAMEORIGIN" },
          { key: "x-content-type-options", value: "nosniff" },
          { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
          { key: "permissions-policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          { key: "content-security-policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
        ],
      },
      { source: "/api/attachments/:path*", headers: [{ key: "content-security-policy", value: "frame-ancestors 'self'; base-uri 'none'" }] },
      {
        source: "/oauth/:path*",
        headers: [
          { key: "x-frame-options", value: "DENY" },
          { key: "content-security-policy", value: "frame-ancestors 'none'" },
          { key: "referrer-policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default config;
