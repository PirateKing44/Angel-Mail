// The app's settings (docs/OPEN-SOURCE-PLAN.md 3.1, roadmap F.1). Two sources, kept apart:
// - angel.config.ts at the repo root: what isn't secret (the product's name, the owner's name,
//   which mail providers and AI engines are on). Optional; every field has a default.
// - env (.env.local or Vercel env): secrets only, plus the deployment switches that already live
//   there (APP_URL, ALLOWED_EMAILS, DEMO_MODE). A secret is never read from the config file, and a
//   setting that looks like one is refused there.
// The parsing and the boot checklist are pure and tested (test/config.test.ts); config() and
// bootCheck() bind them to process.env. instrumentation.ts runs bootCheck() once when the server
// starts, so what is missing is printed then instead of failing on the first request.
import { zoomChecks } from "./zoomauth.ts";
import file from "#config";
import { DEFAULT_APP_NAME, cleanName } from "./brand.ts";
import { LIMIT_NAMES, resolveLimits, type Limit, type LimitName, type Limits } from "./ratelimit.ts";
import { STORAGE_KINDS, pickStorage, type StorageKind } from "./storage.ts";
import { hasAnyone, readAllowList, soleOwner } from "./signin.ts";
import { keyProblems } from "./crypt.ts";
import { TENANCY_MODES, cleanRole, type Tenancy } from "./tenancy.ts";
import { resolveGmailPush, type GmailPush, type Verify } from "./gmailpush.ts";
import { EDITIONS, type EditionId } from "./edition.ts";

type Env = Record<string, string | undefined>;

// Who may do AI work for a skill (docs/ROADMAP.md 5.2).
export const ENGINES = ["rules", "api", "gateway", "desktop", "worker", "agent"] as const;
export type Engine = (typeof ENGINES)[number];

export const MAIL_PROVIDERS = ["gmail", "microsoft"] as const;
export type MailProviderId = (typeof MAIL_PROVIDERS)[number];

// Secrets the code reads, all from env.
export const SECRETS = [
  "SESSION_SECRET",
  "ENCRYPTION_KEY",
  "GOOGLE_CLIENT_SECRET",
  "DATABASE_URL",
  "CRON_SECRET",
  "BLOB_READ_WRITE_TOKEN",
  "S3_SECRET_ACCESS_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "ZOOM_CLIENT_SECRET",
  "ZOOM_OAUTH_CLIENT_SECRET",
  "ZOOM_WEBHOOK_SECRET_TOKEN",
  "GMAIL_PUSH_TOKEN",
  // A hosted edition's email-sending key; a self-hosted server has none.
  "SEQUENZY_API_KEY",
  // The alert webhook (lib/alerts.ts): its URL is the channel's write key.
  "ALERT_WEBHOOK_URL",
  // A hosted edition's own keys: never read here, listed so logs redact them.
  "GATEWAY_ANTHROPIC_KEY",
  "GATEWAY_OPENAI_KEY",
  "GATEWAY_FIREWORKS_KEY",
  "GATEWAY_OPENROUTER_KEY",
  "GATEWAY_VERTEX_CREDENTIALS",
  // Hosted ad conversion settings are unused on self-hosted servers.
  "ADS_META_ACCESS_TOKEN",
  "ADS_OPENAI_CAPI_KEY",
  "ADS_X_PIXEL_TOKEN",
  "ADS_GA4_MP_API_SECRET",
] as const;
export type SecretName = (typeof SECRETS)[number];

// What angel.config.ts may set. Every field is optional.
export type ConfigFile = {
  app?: {
    // The product's name, shown in the UI, the manifest, MCP and agent text (lib/brand.ts APP_NAME).
    name?: string;
    // Public address of this deployment. Falls back to APP_URL, then http://localhost:3400.
    url?: string;
  };
  owner?: {
    // How the product names its owner to agents and in prompts (F.2, lib/owner.ts). Unset: the
    // first name of the signed-in Google profile, else "the owner".
    displayName?: string;
  };
  // A provider on or off. Gmail may also be an object, to set up push (lib/gmailpush.ts, roadmap
  // M4.4): { push: { topic, verify, serviceAccount, audience } }; on unless `on: false`.
  providers?: Partial<Record<MailProviderId, boolean>> & {
    gmail?: boolean | { on?: boolean; push?: { topic?: string; verify?: Verify; serviceAccount?: string; audience?: string } };
  };
  // `embeddings` (M2.6): the model that finds the owner's own replies to similar mail for Draft for
  // me, as a model ref on one of the owner's connections ("openai:text-embedding-3-small",
  // "google:gemini-embedding-001", "ollama:nomic-embed-text"). Unset or false: off, and the examples
  // are picked as before.
  // `factCheck` (M2.5): prices, dates, names and promises in Draft for me's answer that nothing in the
  // conversation or your notes backs become placeholders like [price]. On by default; false keeps
  // only the format check.
  ai?: { engines?: Partial<Record<Engine, boolean>>; embeddings?: string | false; factCheck?: boolean };
  // Rate limits (lib/ratelimit.ts): false switches them all off; per limit, false or { max, seconds }.
  limits?: false | Partial<Record<LimitName, false | Limit>>;
  // Where files attached in the composer wait until they are sent (lib/storage.ts, F.7). "auto"
  // (the default): a Vercel Blob token → vercel-blob, else S3_* in env → s3, else local.
  storage?: { uploads?: StorageKind | "auto" };
  // Accounts (lib/tenancy.ts, F.4). "single" (the default): one account that everyone who may sign in
  // shares, every query as before. "multi" (the cloud): an account per sign-up, each statement scoped
  // to the request's account and held to it by Postgres row-level security. Env SM_TENANCY overrides
  // it, so one checkout can deploy both a self-hosted copy and the cloud.
  tenancy?: Tenancy;
  // Multi mode: the role statements run as, so row-level security applies to them (the owner in
  // DATABASE_URL skips it). Made by hand once (docs/REFERENCE.md, Accounts and row-level security). Env
  // SM_DB_APP_ROLE overrides it.
  database?: { appRole?: string };
  // Which edition this copy runs as (lib/edition.ts): "self-host" (the default) or "cloud", which
  // needs the private cloud package in cloud/ and is only used by the hosted service. Env SM_EDITION
  // overrides it.
  edition?: EditionId;
  // The cloud edition's own settings, read and checked by the cloud package (left as they are here).
  cloud?: Record<string, unknown>;
};

export type Config = {
  app: { name: string; url: string };
  owner: { displayName: string | null };
  providers: Record<MailProviderId, boolean>;
  // Gmail push (lib/gmailpush.ts): off unless a topic and a way to check pushes are set.
  gmailPush: GmailPush;
  ai: { engines: Record<Engine, boolean>; embeddings: string; factCheck: boolean }; // embeddings "" = off
  limits: Limits;
  // `uploads` as set; `use` the store it comes to with this env ("none": attachments are off).
  storage: { uploads: StorageKind | "auto"; use: StorageKind | "none" };
  tenancy: Tenancy;
  database: { appRole: string | null };
  edition: EditionId;
  // angel.config.ts `cloud`, unread by the core: the cloud package parses it.
  cloud: Record<string, unknown>;
  // The built-in demo mailbox (N9): works with nothing configured, never in production.
  demo: boolean;
};

export type Check = {
  level: "error" | "warn" | "info";
  key: string;
  message: string;
};

export const DEFAULT_NAME = DEFAULT_APP_NAME;
export const DEFAULT_URL = "http://localhost:3400";
export const DEFAULT_PROVIDERS: Record<MailProviderId, boolean> = { gmail: true, microsoft: false };
// `gateway` (Sterling's own keys, metered) is the cloud edition's: it switches it on itself when it
// holds keys; a self-hosted server has none, so it stays off here.
export const DEFAULT_ENGINES: Record<Engine, boolean> = {
  rules: true,
  api: true,
  gateway: false,
  desktop: true,
  worker: true,
  agent: true,
};

// Mail providers built into this copy. Microsoft 365 lives on its own branch until MS.1 lands.
export const BUILT_PROVIDERS: readonly MailProviderId[] = ["gmail"];
export const BUILT_ENGINES: readonly Engine[] = ["rules", "api", "desktop", "worker", "agent"];

const KNOWN: Record<string, readonly string[]> = {
  "": ["app", "owner", "providers", "ai", "limits", "storage", "tenancy", "database", "edition", "cloud"],
  app: ["name", "url"],
  owner: ["displayName"],
  providers: MAIL_PROVIDERS,
  "providers.gmail": ["on", "push"],
  "providers.gmail.push": ["topic", "verify", "serviceAccount", "audience"],
  ai: ["engines", "embeddings", "factCheck"],
  "ai.engines": ENGINES,
  limits: LIMIT_NAMES,
  ...Object.fromEntries(LIMIT_NAMES.map((n) => [`limits.${n}`, ["max", "seconds"]])),
  storage: ["uploads"],
  database: ["appRole"],
};

// An embedding model ref: a connection that offers embeddings, then the model id.
export const EMBED_REF = /^(?:openai(?:-[2-5])?|google|ollama):[A-Za-z0-9._:/-]{1,120}$/;

const SECRET_KEY = /secret|password|passwd|token|api[_-]?key|private[_-]?key|credential/i;
const SECRET_VALUE = /^(sk-|sk-ant-|sk-or-|AIza|ghp_|gho_|xox[abp]-|smt_|smw_|-----BEGIN)/;

// The demo rule (N9). The demo mailbox never runs on a deployed copy, Vercel or not. It is a tool
// for building Angel Mail: only a development server (`npm run dev`, `next dev`) that is told so
// with DEMO_MODE=1 runs it (SELF.1, 2026-12-02: no demo version for people who host it). A server
// with nothing set up shows /setup instead.
export function isDemoEnv(env: Env): boolean {
  return env.DEMO_MODE === "1" && env.NODE_ENV !== "production" && !env.VERCEL;
}

// Which Postgres driver DATABASE_URL gets (lib/db.ts). Neon's serverless driver talks to Neon over
// its own proxy, so any other Postgres (Docker, RDS, Supabase) needs node-postgres. DATABASE_DRIVER
// (neon | pg) decides when set; else Vercel and Neon hosts use Neon, as they always have, and
// everything else pg.
export function dbDriver(env: Env): "neon" | "pg" {
  const v = (env.DATABASE_DRIVER || "").trim().toLowerCase();
  if (v === "neon" || v === "pg") return v;
  if (env.VERCEL) return "neon";
  try {
    const host = new URL((env.DATABASE_URL || "").trim()).hostname.toLowerCase();
    return host.endsWith(".neon.tech") || host.endsWith(".neon.build") ? "neon" : "pg";
  } catch {
    return "pg";
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Settings that hold a secret, anywhere in the file, by name or by the look of the value.
export function secretsIn(raw: unknown, path = ""): string[] {
  if (!isRecord(raw)) return [];
  const found: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const at = path ? `${path}.${k}` : k;
    if (SECRET_KEY.test(k) || (typeof v === "string" && SECRET_VALUE.test(v.trim()))) found.push(at);
    else found.push(...secretsIn(v, at));
  }
  return found;
}

function unknownKeys(raw: unknown, path = ""): string[] {
  if (!isRecord(raw)) return [];
  const allowed = KNOWN[path];
  if (!allowed) return [];
  const found: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const at = path ? `${path}.${k}` : k;
    if (!allowed.includes(k)) found.push(at);
    else found.push(...unknownKeys(v, at));
  }
  return found;
}

// A copy of `raw` without the settings at the given paths.
function withoutPaths(raw: unknown, path: string, drop: Set<string>): unknown {
  if (!isRecord(raw)) return raw;
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([k]) => !drop.has(`${path}.${k}`))
      .map(([k, v]) => [k, withoutPaths(v, `${path}.${k}`, drop)]),
  );
}

function cleanUrl(v: string): string | null {
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

const cleanText = cleanName;

function switches<K extends string>(
  raw: unknown,
  keys: readonly K[],
  defaults: Record<K, boolean>,
  path: string,
  checks: Check[],
): Record<K, boolean> {
  const out = { ...defaults };
  if (raw === undefined) return out;
  if (!isRecord(raw)) {
    checks.push({ level: "warn", key: path, message: `${path} in angel.config.ts should be an object of true/false; using the defaults.` });
    return out;
  }
  for (const k of keys) {
    const v = raw[k];
    if (v === undefined) continue;
    if (typeof v === "boolean") out[k] = v;
    else checks.push({ level: "warn", key: `${path}.${k}`, message: `${path}.${k} in angel.config.ts should be true or false; using ${defaults[k]}.` });
  }
  return out;
}

// angel.config.ts + env → the settings, and what was wrong with the file. Never throws: a bad
// value falls back to its default and is reported.
export function resolveConfig(raw: unknown, env: Env): { config: Config; checks: Check[] } {
  const checks: Check[] = [];
  if (raw !== undefined && !isRecord(raw)) {
    checks.push({ level: "warn", key: "angel.config.ts", message: "angel.config.ts should export an object; using the defaults." });
    raw = {};
  }
  const f = (raw ?? {}) as Record<string, unknown>;

  for (const at of secretsIn(f)) {
    checks.push({
      level: "error",
      key: at,
      message: `${at} in angel.config.ts looks like a secret, so it was ignored. Secrets go in env (.env.local or Vercel env), never in the config file.`,
    });
  }
  const secret = new Set(secretsIn(f));
  for (const at of unknownKeys(f)) {
    if (!secret.has(at)) checks.push({ level: "warn", key: at, message: `${at} in angel.config.ts is not a setting; ignored.` });
  }

  const app = isRecord(f.app) ? f.app : {};
  const owner = isRecord(f.owner) ? f.owner : {};
  const ai = isRecord(f.ai) ? f.ai : {};
  const storage = isRecord(f.storage) ? f.storage : {};

  let name = DEFAULT_NAME;
  if (app.name !== undefined) {
    const n = cleanText(app.name, 60);
    if (n) name = n;
    else checks.push({ level: "warn", key: "app.name", message: `app.name should be a name of 1–60 characters; using "${DEFAULT_NAME}".` });
  }

  let url = DEFAULT_URL;
  const fromFile = typeof app.url === "string" && app.url.trim() ? app.url : undefined;
  const given = fromFile ?? env.APP_URL?.trim();
  if (given) {
    const u = cleanUrl(given);
    if (u) url = u;
    else checks.push({ level: "warn", key: fromFile ? "app.url" : "APP_URL", message: `${fromFile ? "app.url" : "APP_URL"} should be an http(s) address like https://mail.example.com; using ${DEFAULT_URL}.` });
  }

  let displayName: string | null = null;
  if (owner.displayName !== undefined && !secret.has("owner.displayName")) {
    displayName = cleanText(owner.displayName, 80);
    if (!displayName) checks.push({ level: "warn", key: "owner.displayName", message: "owner.displayName should be a name of 1–80 characters; ignored." });
  }

  // providers.gmail may be an object holding the push settings; the switch is its `on` (default true).
  let providersRaw = f.providers;
  let pushRaw: unknown;
  if (isRecord(providersRaw) && isRecord(providersRaw.gmail)) {
    const g = providersRaw.gmail;
    pushRaw = g.push;
    providersRaw = { ...providersRaw, gmail: g.on === undefined ? true : g.on };
  }
  const providers = switches(providersRaw, MAIL_PROVIDERS, DEFAULT_PROVIDERS, "providers", checks);
  const engines = switches(ai.engines, ENGINES, DEFAULT_ENGINES, "ai.engines", checks);
  let embeddings = "";
  if (ai.embeddings !== undefined && ai.embeddings !== false && ai.embeddings !== "") {
    if (typeof ai.embeddings === "string" && EMBED_REF.test(ai.embeddings.trim())) embeddings = ai.embeddings.trim();
    else checks.push({ level: "warn", key: "ai.embeddings", message: 'ai.embeddings should be a model on an OpenAI-compatible, Gemini or Ollama connection, like "openai:text-embedding-3-small"; off.' });
  }
  let factCheck = true;
  if (ai.factCheck !== undefined) {
    if (typeof ai.factCheck === "boolean") factCheck = ai.factCheck;
    else checks.push({ level: "warn", key: "ai.factCheck", message: "ai.factCheck should be true or false; on." });
  }
  const { limits, problems } = resolveLimits(f.limits);
  for (const p of problems) checks.push({ level: "warn", ...p });

  let uploads: StorageKind | "auto" = "auto";
  if (storage.uploads !== undefined) {
    if (storage.uploads === "auto" || STORAGE_KINDS.includes(storage.uploads as StorageKind)) uploads = storage.uploads as StorageKind | "auto";
    else checks.push({ level: "warn", key: "storage.uploads", message: `storage.uploads should be one of auto, ${STORAGE_KINDS.join(", ")}; using auto.` });
  }
  let tenancy: Tenancy = "single";
  const askedTenancy = env.SM_TENANCY?.trim() || f.tenancy;
  if (askedTenancy !== undefined) {
    if (TENANCY_MODES.includes(askedTenancy as Tenancy)) tenancy = askedTenancy as Tenancy;
    else checks.push({ level: "warn", key: env.SM_TENANCY?.trim() ? "SM_TENANCY" : "tenancy", message: `tenancy should be "single" or "multi"; using "single".` });
  }
  const database = isRecord(f.database) ? f.database : {};
  let appRole: string | null = null;
  const askedRole = env.SM_DB_APP_ROLE?.trim() || database.appRole;
  if (askedRole !== undefined) {
    appRole = cleanRole(askedRole);
    if (!appRole) checks.push({ level: "warn", key: env.SM_DB_APP_ROLE?.trim() ? "SM_DB_APP_ROLE" : "database.appRole", message: "database.appRole should be a Postgres role name (lower case letters, digits, _); ignored." });
  }
  let edition: EditionId = "self-host";
  const askedEdition = env.SM_EDITION?.trim() || f.edition;
  if (askedEdition !== undefined) {
    if (EDITIONS.includes(askedEdition as EditionId)) edition = askedEdition as EditionId;
    else checks.push({ level: "warn", key: env.SM_EDITION?.trim() ? "SM_EDITION" : "edition", message: `edition should be "self-host" or "cloud"; using "self-host".` });
  }
  // Passed on without the settings that looked like secrets (reported above).
  const cloud = isRecord(f.cloud) && !secret.has("cloud") ? (withoutPaths(f.cloud, "cloud", secret) as Record<string, unknown>) : {};
  const demo = isDemoEnv(env);
  const pushed = resolveGmailPush(pushRaw, env, url, { demo, gmail: providers.gmail });
  for (const p of pushed.problems) checks.push(p);
  const use = pickStorage(uploads === "auto" ? null : uploads, env, demo).kind;

  return {
    config: { app: { name, url }, owner: { displayName }, providers, gmailPush: pushed.push, ai: { engines, embeddings, factCheck }, limits, storage: { uploads, use }, tenancy, database: { appRole }, edition, cloud, demo },
    checks,
  };
}

const has = (env: Env, k: string) => !!env[k]?.trim();

// What this deployment still needs, given the settings and env. Demo mode needs nothing (N9).
export function checkConfig(config: Config, env: Env): Check[] {
  const out: Check[] = [];
  const add = (level: Check["level"], key: string, message: string) => out.push({ level, key, message });
  const deployed = !!env.VERCEL || env.NODE_ENV === "production";
  const production = env.VERCEL ? env.VERCEL_ENV === "production" : env.NODE_ENV === "production";

  for (const p of MAIL_PROVIDERS) {
    if (config.providers[p] && !BUILT_PROVIDERS.includes(p)) {
      add("warn", `providers.${p}`, `providers.${p} is on, but this copy has no ${p === "microsoft" ? "Microsoft 365" : p} provider yet; it stays off.`);
    }
  }
  for (const e of ENGINES) {
    if (config.ai.engines[e] && !BUILT_ENGINES.includes(e)) {
      add("warn", `ai.engines.${e}`, e === "gateway" ? "ai.engines.gateway is on, but the gateway is the cloud edition's (Sterling's own keys); it stays off." : `ai.engines.${e} is on, but the ${e} engine isn't built yet; it stays off.`);
    }
  }

  // Upload storage (lib/storage.ts): what it comes to and what stops it, demo included.
  for (const n of pickStorage(config.storage.uploads === "auto" ? null : config.storage.uploads, env, config.demo).notes) add(n.level, n.key, n.message);

  // The keys stored data is encrypted with (lib/crypt.ts). A malformed ENCRYPTION_KEY stops every
  // read and write of it, demo included, rather than writing with another key.
  for (const p of keyProblems(env)) add("error", "ENCRYPTION_KEY", `ENCRYPTION_KEY: ${p}.`);

  // Accounts (lib/tenancy.ts). Row-level security never applies to the tables' owner, a superuser
  // (the embedded database runs as one) or a BYPASSRLS role, so multi mode needs database.appRole.
  if (config.tenancy === "multi") {
    if (!config.database.appRole) add("warn", "database.appRole", "tenancy is multi but database.appRole is unset: row-level security only holds if the role in DATABASE_URL owns no tables and can't bypass it (docs/REFERENCE.md, Accounts and row-level security).");
    else add("info", "tenancy", `Accounts: multi, statements run as ${config.database.appRole} under row-level security.`);
  }

  if (config.demo) {
    add("info", "DEMO_MODE", "Demo mailbox (DEMO_MODE=1, for building Angel Mail): made-up mail on this development server only. Remove DEMO_MODE to use Gmail.");
    return out;
  }

  if (env.DEMO_MODE === "1") add("warn", "DEMO_MODE", "DEMO_MODE=1 is ignored here: the demo mailbox only runs on a development server (npm run dev).");

  const mail = BUILT_PROVIDERS.filter((p) => config.providers[p]);
  if (!mail.length) add("error", "providers", "No mail provider is on: set providers.gmail to true in angel.config.ts.");
  if (config.providers.gmail) {
    if (!has(env, "GOOGLE_CLIENT_ID")) add("error", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_ID missing: create a Google OAuth client; /setup walks you through it.");
    if (!has(env, "GOOGLE_CLIENT_SECRET")) add("error", "GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET missing: it comes with the Google OAuth client (/setup).");
  }

  const session = env.SESSION_SECRET?.trim() ?? "";
  if (!session) add("error", "SESSION_SECRET", "SESSION_SECRET missing: 32+ random characters (openssl rand -base64 32). Nobody can sign in without it.");
  else if (session.length < 32) add("error", "SESSION_SECRET", "SESSION_SECRET is too short: use 32+ random characters (openssl rand -base64 32).");

  if (!has(env, "ENCRYPTION_KEY")) {
    add("info", "ENCRYPTION_KEY", "No ENCRYPTION_KEY: stored tokens and mail are encrypted with the key from SESSION_SECRET; set ENCRYPTION_KEY to separate them (docs/REFERENCE.md, Encryption keys).");
  }

  const allowed = readAllowList(env);
  for (const r of allowed.refused) add("warn", "ALLOWED_DOMAINS", `ALLOWED_DOMAINS: ${r.domain} is ignored (${r.why}).`);
  // Single tenancy is one person's server (lib/signin.ts soleOwner).
  const single = config.tenancy !== "multi";
  if (single && allowed.emails.length > 1) add("warn", "ALLOWED_EMAILS", `ALLOWED_EMAILS lists ${allowed.emails.length} addresses, but a server belongs to one person: only the first can sign in. Link your other inboxes after signing in; someone else runs a server of their own.`);
  if (single && allowed.domains.length) add("warn", "ALLOWED_DOMAINS", "ALLOWED_DOMAINS is ignored: a server belongs to one person. Put your address in ALLOWED_EMAILS.");
  const someone = hasAnyone(single ? soleOwner(allowed) : allowed);
  // An edition (the cloud) takes sign-ups by invite, so nobody has to be listed (lib/setup.ts setupStatus).
  if (!someone && config.edition !== "self-host") add("info", "ALLOWED_EMAILS", `No ALLOWED_EMAILS: new accounts sign up through the ${config.edition} edition; an address listed there would skip the invite.`);
  else if (!someone) add("error", "ALLOWED_EMAILS", "ALLOWED_EMAILS missing: the Google account this server belongs to. Nobody can sign in without it.");

  if (deployed) {
    if (!has(env, "APP_URL")) add("error", "APP_URL", `APP_URL missing: the public https address of this deployment (sign-in and tracking pixels use it; now ${config.app.url}).`);
    else if (!config.app.url.startsWith("https://")) add("warn", "APP_URL", `APP_URL should be https in a deployment (now ${config.app.url}).`);
  }

  if (!env.VERCEL && config.app.url.startsWith("https://") && !has(env, "SM_TRUSTED_PROXY_HOPS"))
    add("warn", "SM_TRUSTED_PROXY_HOPS", "SM_TRUSTED_PROXY_HOPS isn't set: rate limits can't tell callers apart behind your proxy, so they all share one. Set it to how many proxies stand in front of the app (usually 1).");

  if (env.VERCEL) {
    if (!has(env, "DATABASE_URL")) add("error", "DATABASE_URL", "DATABASE_URL missing: a deployment needs Postgres (Neon); the embedded one doesn't keep data here.");
    if (production && !has(env, "CRON_SECRET")) add("warn", "CRON_SECRET", "CRON_SECRET missing: reminders, auto triage and unsubscribe retries only run when the Inbox is opened.");
  } else if (!has(env, "DATABASE_URL")) {
    add("info", "DATABASE_URL", `No DATABASE_URL: using the embedded Postgres in ${env.SM_DB_DIR || "~/SterlingMail/db"}.`);
  }

  for (const line of zoomChecks(env)) add("warn", "ZOOM", line);

  if (config.ai.engines.api && !has(env, "ANTHROPIC_API_KEY") && !has(env, "OPENAI_API_KEY")) {
    add("info", "ai.engines.api", "No model key in env: keys can be added in Settings → AI connections.");
  }
  return out;
}

const MARK: Record<Check["level"], string> = { error: "✗", warn: "!", info: "·" };

// The checklist printed at boot. `next`: the setup link while the server isn't set up (lib/setup.ts
// setupLine), as its last line so it isn't missed.
export function formatChecks(config: Config, checks: Check[], next: string | null = null): string {
  const errors = checks.filter((c) => c.level === "error").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  const mail = BUILT_PROVIDERS.filter((p) => config.providers[p]);
  const engines = BUILT_ENGINES.filter((e) => config.ai.engines[e]);
  const summary = [
    config.demo ? "demo mailbox" : `mail: ${mail.join(", ") || "none"}`,
    `AI engines: ${engines.join(", ") || "none"}`,
    `uploads: ${config.storage.use === "none" ? "off" : config.storage.use}`,
    ...(config.tenancy === "multi" ? ["accounts: multi"] : []),
    ...(config.edition !== "self-host" ? [`edition: ${config.edition}`] : []),
    config.app.url,
  ].join(" · ");
  const state = errors
    ? `${errors} missing${warns ? `, ${warns} to check` : ""}`
    : warns
      ? `${warns} to check`
      : "ready";
  const order = { error: 0, warn: 1, info: 2 };
  const lines = [...checks].sort((a, b) => order[a.level] - order[b.level]).map((c) => `  ${MARK[c.level]} ${c.message}`);
  return [`${config.app.name} config: ${state} (${summary})`, ...lines, ...(next ? [`  → ${next}`] : [])].join("\n");
}

// The edition's checklist lines (lib/editionserver.ts editionChecks), or "" when it has none.
export function formatEditionChecks(checks: Check[]): string {
  return checks.map((c) => `${MARK[c.level]} ${c.message}`).join("\n");
}

let cached: { config: Config; checks: Check[] } | null = null;

function load(): { config: Config; checks: Check[] } {
  cached ??= resolveConfig(file, process.env);
  return cached;
}

// The settings, read once per server.
export function config(): Config {
  return load().config;
}

// A secret, from env only.
export function secret(name: SecretName): string | undefined {
  return process.env[name]?.trim() || undefined;
}

// Prints the checklist once at boot (instrumentation.ts), with the setup link `next` at the end
// while the server isn't set up. Never throws: a missing setting is reported here and refused by the
// code that needs it.
export function bootCheck(log: Pick<Console, "log" | "warn" | "error"> = console, next: string | null = null): Check[] {
  const { config: c, checks: fileChecks } = load();
  const checks = [...fileChecks, ...checkConfig(c, process.env)];
  const text = formatChecks(c, checks, next);
  if (checks.some((x) => x.level === "error")) log.error(text);
  else if (checks.some((x) => x.level === "warn")) log.warn(text);
  else log.log(text);
  return checks;
}
