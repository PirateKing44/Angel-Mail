// Settings for this copy of Angel Mail (read by lib/config.ts). Everything here is optional: delete
// a line and its default (shown) applies, so the app runs with this file as it is. The server prints
// a checklist at start-up saying what is still missing.
//
// Never put a secret here. Secrets live in env only (.env.local locally, Vercel env when deployed;
// .env.example lists them): SESSION_SECRET, GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, DATABASE_URL,
// CRON_SECRET, BLOB_READ_WRITE_TOKEN, S3_*, ANTHROPIC_API_KEY, OPENAI_API_KEY, ZOOM_*. A setting here that
// looks like a secret is ignored and reported.
import type { ConfigFile } from "./lib/config.ts";

const config: ConfigFile = {
  app: {
    // The product's name: page titles, the sign-in page, Settings, MCP and what agents are told.
    name: "Angel Mail",
    // Public address of this deployment. Unset: APP_URL from env, else http://localhost:3400.
    // url: "https://mail.example.com",
  },

  owner: {
    // How the product names you to agents and in its prompts. Unset: the first name on your
    // Google profile, else "the owner".
    // displayName: "Alex",
  },

  // Mail providers. Microsoft 365 isn't in this copy yet (roadmap MS.1).
  // Gmail push (docs/REFERENCE.md, Gmail push): instead of `gmail: true`, an object turns it on; off unless set.
  //   gmail: { push: { topic: "projects/<project>/topics/<topic>", serviceAccount: "<invoker>@<project>.iam.gserviceaccount.com" } },
  // (or GMAIL_PUSH_TOPIC / GMAIL_PUSH_SERVICE_ACCOUNT in env; the shared GMAIL_PUSH_TOKEN is env only).
  providers: {
    gmail: true,
    microsoft: false,
  },

  // Who may do AI work (docs/ROADMAP.md 5.2). Switching one off here takes it away from every skill.
  ai: {
    engines: {
      rules: true, // code only, free: sorting by rules and sender habits
      api: true, // a model through your own keys (Settings → AI connections) or Ollama
      gateway: false, // Sterling's metered keys: the cloud edition switches it on when it holds keys
      desktop: true, // the Mac app runs Claude Code when you press Draft for me
      worker: true, // `angel worker` on an always-on computer of yours
      agent: true, // an MCP client (Claude Code, Codex, the Claude app) does the work
    },
    // Draft for me's examples by similarity: 5–10 of your own sent replies to mail like the one you
    // answer, found with an embedding model on one of your connections (Settings → AI connections).
    // Only vectors and Gmail message ids are kept, never the text. Off: the examples are your
    // recent sent mail, to this person first.
    // embeddings: "openai:text-embedding-3-small", // or "google:gemini-embedding-001", "ollama:nomic-embed-text"
    // Draft for me's fact check: prices, dates, names and promises nothing in the conversation or
    // your notes backs become placeholders like [price], listed under the draft. false keeps only
    // the format check (line breaks, no markdown).
    // factCheck: true,
  },

  // Rate limits, counted in the database (lib/ratelimit.ts has the list and the defaults). A request
  // over one gets 429 with Retry-After. `limits: false` switches them all off; per limit, false or
  // { max, seconds } replaces the default.
  // limits: {
  //   mcp: { max: 600, seconds: 60 }, // per IP
  //   send: { max: 300, seconds: 3600 }, // per owner
  // },
  // Where files attached in the composer wait until the email is sent (deleted then, or after 7
  // days). "auto": a Vercel Blob store when BLOB_READ_WRITE_TOKEN is set, else an S3-compatible
  // bucket when S3_* is set (AWS S3, Cloudflare R2, MinIO), else a folder next to the database.
  // Or name one: "vercel-blob", "s3", "local".
  storage: {
    uploads: "auto",
  },

  // Accounts (roadmap F.4). "single": one account that everyone in ALLOWED_EMAILS shares, as a
  // self-hosted copy always has. "multi" is the cloud's: an account per sign-up, kept apart by Postgres
  // row-level security; it needs the database role in database.appRole (docs/REFERENCE.md, Accounts and
  // row-level security).
  // tenancy: "single",
  // database: { appRole: "sterling_app" },
};

export default config;
