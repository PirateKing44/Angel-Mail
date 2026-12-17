import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ENGINES,
  DEFAULT_NAME,
  checkConfig,
  dbDriver,
  formatChecks,
  isDemoEnv,
  resolveConfig,
  secretsIn,
} from "../lib/config.ts";
import file from "#config";

const READY = {
  GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "x",
  SESSION_SECRET: "a".repeat(32),
  ALLOWED_EMAILS: "owner@example.com",
};
const VERCEL_PROD = {
  ...READY,
  VERCEL: "1",
  VERCEL_ENV: "production",
  APP_URL: "https://mail.example.com",
  DATABASE_URL: "postgres://x",
  BLOB_READ_WRITE_TOKEN: "x",
  CRON_SECRET: "x",
};
const keys = (checks: { level: string; key: string }[], level: string) =>
  checks.filter((c) => c.level === level).map((c) => c.key).sort();

test("nothing set: defaults and no demo; with DEMO_MODE=1 the demo mailbox, nothing missing (N9, SELF.1)", () => {
  assert.equal(resolveConfig(undefined, {}).config.demo, false);
  const { config, checks } = resolveConfig(undefined, { DEMO_MODE: "1" });
  assert.equal(config.app.name, DEFAULT_NAME);
  assert.equal(config.app.url, "http://localhost:3400");
  assert.equal(config.owner.displayName, null);
  assert.deepEqual(config.providers, { gmail: true, microsoft: false });
  assert.deepEqual(config.ai.engines, DEFAULT_ENGINES);
  assert.equal(config.demo, true);
  assert.deepEqual(checks, []);
  const boot = checkConfig(config, { DEMO_MODE: "1" });
  assert.deepEqual(keys(boot, "error"), []);
  assert.deepEqual(keys(boot, "warn"), []);
  assert.match(formatChecks(config, boot), /^Angel Mail config: ready \(demo mailbox/);
  assert.match(boot.find((c) => c.key === "DEMO_MODE")!.message, /for building Angel Mail[\s\S]*Remove DEMO_MODE to use Gmail/);
});

test("the boot checklist ends with the setup link while the server isn't set up", () => {
  const { config } = resolveConfig({}, {});
  const line = "To finish setting up, open http://localhost:3400/setup?code=abcd-efgh-jkmn (setup code abcd-efgh-jkmn).";
  const text = formatChecks(config, checkConfig(config, {}), line);
  assert.equal(text.split("\n").at(-1), `  → ${line}`);
  assert.doesNotMatch(formatChecks(config, checkConfig(config, {})), /^  → /m);
});

test("the cloud edition takes sign-ups: no ALLOWED_EMAILS is not an error there", () => {
  const env = { ...READY, ALLOWED_EMAILS: "" };
  const self = resolveConfig({}, env).config;
  assert.deepEqual(keys(checkConfig(self, env), "error"), ["ALLOWED_EMAILS"]);
  const cloud = resolveConfig({ edition: "cloud" }, env).config;
  assert.deepEqual(keys(checkConfig(cloud, env), "error"), []);
  assert.match(checkConfig(cloud, env).find((c) => c.key === "ALLOWED_EMAILS")!.message, /sign up through the cloud edition/);
});

test("SM_TENANCY and SM_DB_APP_ROLE override the file, so one checkout deploys self-host and the cloud", () => {
  const file = { tenancy: "single" as const, database: { appRole: "file_role" } };
  const plain = resolveConfig(file, {}).config;
  assert.equal(plain.tenancy, "single");
  assert.equal(plain.database.appRole, "file_role");
  const cloud = resolveConfig(file, { SM_TENANCY: "multi", SM_DB_APP_ROLE: "angel_app" }).config;
  assert.equal(cloud.tenancy, "multi");
  assert.equal(cloud.database.appRole, "angel_app");
  const bad = resolveConfig({}, { SM_TENANCY: "many", SM_DB_APP_ROLE: "Bad-Role" });
  assert.equal(bad.config.tenancy, "single");
  assert.equal(bad.config.database.appRole, null);
  assert.deepEqual(bad.checks.filter((c) => c.key.startsWith("SM_")).map((c) => c.key).sort(), ["SM_DB_APP_ROLE", "SM_TENANCY"]);
});

test("the shipped angel.config.ts is clean and boots the demo", () => {
  const { config, checks } = resolveConfig(file, { DEMO_MODE: "1" });
  assert.deepEqual(checks, []);
  assert.equal(config.app.name, "Angel Mail");
  assert.equal(config.demo, true);
  assert.deepEqual(keys(checkConfig(config, { DEMO_MODE: "1" }), "error"), []);
});

test("demo rule: only a development server told DEMO_MODE=1, never a deployed copy (SELF.1)", () => {
  // Nothing set up: /setup, never a demo (a fresh install used to open the demo mailbox).
  assert.equal(isDemoEnv({}), false);
  assert.equal(isDemoEnv({ NODE_ENV: "development" }), false);
  assert.equal(isDemoEnv(READY), false);
  // The switch for building Angel Mail.
  assert.equal(isDemoEnv({ DEMO_MODE: "1" }), true);
  assert.equal(isDemoEnv({ NODE_ENV: "development", DEMO_MODE: "1", ...READY }), true);
  // Never deployed: next start, Docker, Vercel production or preview.
  assert.equal(isDemoEnv({ NODE_ENV: "production", DEMO_MODE: "1" }), false);
  assert.equal(isDemoEnv({ NODE_ENV: "production", SM_DOCKER: "1", DEMO_MODE: "1" }), false);
  assert.equal(isDemoEnv({ VERCEL: "1", VERCEL_ENV: "production", DEMO_MODE: "1" }), false);
  assert.equal(isDemoEnv({ VERCEL: "1", VERCEL_ENV: "preview", DEMO_MODE: "1" }), false);
});

test("database driver: Neon for Neon and on Vercel, node-postgres for any other Postgres", () => {
  const neon = "postgres://u:p@ep-x-pooler.us-east-2.aws.neon.tech/db?sslmode=require";
  assert.equal(dbDriver({ DATABASE_URL: neon }), "neon");
  assert.equal(dbDriver({ VERCEL: "1", DATABASE_URL: "postgres://u:p@db.example.com/db" }), "neon");
  assert.equal(dbDriver({ DATABASE_URL: "postgres://angel:pw@postgres:5432/angel" }), "pg");
  assert.equal(dbDriver({ DATABASE_URL: neon, DATABASE_DRIVER: "pg" }), "pg");
  assert.equal(dbDriver({ VERCEL: "1", DATABASE_URL: "x", DATABASE_DRIVER: "PG" }), "pg");
  assert.equal(dbDriver({ DATABASE_URL: "not a url" }), "pg");
});

test("sign-in rule in the checklist: a domain counts, a public mail domain is refused", () => {
  const { config } = resolveConfig(undefined, READY);
  const env = { ...READY, ALLOWED_EMAILS: "", ALLOWED_DOMAINS: "company.com, gmail.com" };
  const multi = { ...config, tenancy: "multi" as const };
  const checks = checkConfig(multi, env);
  assert.deepEqual(keys(checks, "error").filter((k) => k === "ALLOWED_EMAILS"), []);
  assert.deepEqual(keys(checks, "warn").filter((k) => k.startsWith("ALLOWED")), ["ALLOWED_DOMAINS"]);
  // One person's server: a domain lets nobody in, and a second address is named as ignored.
  assert.deepEqual(keys(checkConfig(config, env), "error"), ["ALLOWED_EMAILS"]);
  const two = checkConfig(config, { ...READY, ALLOWED_EMAILS: "owner@example.com, second@example.com" });
  assert.deepEqual(keys(two, "error"), []);
  assert.deepEqual(keys(two, "warn"), ["ALLOWED_EMAILS"]);
  assert.deepEqual(keys(checkConfig(config, { ...READY, ALLOWED_EMAILS: "", ALLOWED_DOMAINS: "gmail.com" }), "error"), ["ALLOWED_EMAILS"]);
});

test("settings from the file", () => {
  const { config, checks } = resolveConfig(
    {
      app: { name: "  Angel   Mail ", url: "https://mail.example.com/some/path" },
      owner: { displayName: "Alex" },
      providers: { gmail: true },
      ai: { engines: { api: false, worker: false } },
    },
    { APP_URL: "https://ignored.example.com", DEMO_MODE: "1" },
  );
  assert.deepEqual(checks, []);
  assert.equal(config.app.name, "Angel Mail");
  assert.equal(config.app.url, "https://mail.example.com");
  assert.equal(config.owner.displayName, "Alex");
  assert.equal(config.ai.engines.api, false);
  assert.equal(config.ai.engines.worker, false);
  assert.equal(config.ai.engines.rules, true);
});

test("app.url falls back to APP_URL", () => {
  assert.equal(resolveConfig({}, { APP_URL: "https://mail.example.com/" }).config.app.url, "https://mail.example.com");
  const bad = resolveConfig({}, { APP_URL: "ftp://x" });
  assert.equal(bad.config.app.url, "http://localhost:3400");
  assert.deepEqual(keys(bad.checks, "warn"), ["APP_URL"]);
});

test("bad values fall back to defaults and are reported, never thrown", () => {
  const { config, checks } = resolveConfig(
    {
      app: { name: "", url: "javascript:alert(1)" },
      owner: { displayName: 42 },
      providers: { gmail: "yes" },
      ai: { engines: "all" },
      theme: "dark",
    },
    {},
  );
  assert.equal(config.app.name, DEFAULT_NAME);
  assert.equal(config.app.url, "http://localhost:3400");
  assert.equal(config.owner.displayName, null);
  assert.equal(config.providers.gmail, true);
  assert.deepEqual(config.ai.engines, DEFAULT_ENGINES);
  assert.deepEqual(keys(checks, "warn"), ["ai.engines", "app.name", "app.url", "owner.displayName", "providers.gmail", "theme"]);
  assert.deepEqual(resolveConfig("nope", {}).checks.map((c) => c.key), ["angel.config.ts"]);
});

test("secrets are refused in the config file", () => {
  assert.deepEqual(secretsIn({ app: { name: "x" } }), []);
  assert.deepEqual(
    secretsIn({ sessionSecret: "x", google: { clientSecret: "y" }, ai: { anthropicApiKey: "z" }, owner: { displayName: "sk-ant-abc" } }).sort(),
    ["ai.anthropicApiKey", "google.clientSecret", "owner.displayName", "sessionSecret"],
  );
  const { config, checks } = resolveConfig({ owner: { displayName: "sk-ant-abc" }, databaseUrlPassword: "p" }, {});
  assert.equal(config.owner.displayName, null);
  assert.deepEqual(keys(checks, "error"), ["databaseUrlPassword", "owner.displayName"]);
  assert.deepEqual(keys(checks, "warn"), []);
  for (const c of checks) assert.doesNotMatch(c.message, /sk-ant-abc/);
});

test("live, nothing set: lists everything missing", () => {
  const { config } = resolveConfig({}, { DEMO_MODE: "0", GOOGLE_CLIENT_ID: "id" });
  assert.equal(config.demo, false);
  const checks = checkConfig(config, { GOOGLE_CLIENT_ID: "id" });
  assert.deepEqual(keys(checks, "error"), ["ALLOWED_EMAILS", "GOOGLE_CLIENT_SECRET", "SESSION_SECRET"]);
  assert.match(formatChecks(config, checks), /config: 3 missing/);
});

test("live and ready locally", () => {
  const { config } = resolveConfig({}, READY);
  const checks = checkConfig(config, READY);
  assert.deepEqual(keys(checks, "error"), []);
  assert.deepEqual(keys(checks, "warn"), []);
  assert.match(formatChecks(config, checks), /config: ready \(mail: gmail/);
});

test("short SESSION_SECRET is an error", () => {
  const env = { ...READY, SESSION_SECRET: "short" };
  assert.deepEqual(keys(checkConfig(resolveConfig({}, env).config, env), "error"), ["SESSION_SECRET"]);
});

test("Vercel production: everything a deployment needs", () => {
  const ready = checkConfig(resolveConfig({}, VERCEL_PROD).config, VERCEL_PROD);
  assert.deepEqual(keys(ready, "error"), []);
  assert.deepEqual(keys(ready, "warn"), []);

  const bare = { VERCEL: "1", VERCEL_ENV: "production", DEMO_MODE: "1" };
  const { config } = resolveConfig({}, bare);
  assert.equal(config.demo, false);
  const checks = checkConfig(config, bare);
  assert.deepEqual(keys(checks, "error"), [
    "ALLOWED_EMAILS",
    "APP_URL",
    "DATABASE_URL",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "SESSION_SECRET",
  ]);
  assert.deepEqual(keys(checks, "warn"), ["BLOB_READ_WRITE_TOKEN", "CRON_SECRET", "DEMO_MODE"]);

  const http = { ...VERCEL_PROD, APP_URL: "http://mail.example.com" };
  assert.deepEqual(keys(checkConfig(resolveConfig({}, http).config, http), "warn"), ["APP_URL"]);
});

test("providers and engines that aren't built stay off with a warning", () => {
  const { config } = resolveConfig({ providers: { gmail: false, microsoft: true }, ai: { engines: { gateway: true } } }, READY);
  const checks = checkConfig(config, READY);
  assert.deepEqual(keys(checks, "warn"), ["ai.engines.gateway", "providers.microsoft"]);
  assert.deepEqual(keys(checks, "error"), ["providers"]);
  const text = formatChecks(config, checks);
  assert.match(text, /mail: none/);
  assert.match(text, /AI engines: rules, api, desktop, worker, agent/);
});

test("half a Zoom setup is flagged; no model key is only a note", () => {
  const env = { ...READY, ZOOM_CLIENT_ID: "x" };
  const checks = checkConfig(resolveConfig({}, env).config, env);
  const zoom = checks.find((c) => c.key === "ZOOM");
  assert.equal(zoom?.level, "warn");
  assert.match(zoom!.message, /ZOOM_ACCOUNT_ID, ZOOM_CLIENT_SECRET missing/);
  assert.equal(checks.find((c) => c.key === "ai.engines.api")?.level, "info");
  assert.equal(checkConfig(resolveConfig({}, { ...READY, OPENAI_API_KEY: "k" }).config, { ...READY, OPENAI_API_KEY: "k" }).some((c) => c.key === "ai.engines.api"), false);
});

test("the checklist names the env variable, never its value", () => {
  const env = { ...READY, SESSION_SECRET: "tooshort-but-secret" };
  const text = formatChecks(resolveConfig({}, env).config, checkConfig(resolveConfig({}, env).config, env));
  assert.match(text, /SESSION_SECRET is too short/);
  assert.doesNotMatch(text, /tooshort-but-secret/);
  assert.doesNotMatch(text, /id\.apps\.googleusercontent/);
});

test("storage.uploads: auto by default, a named store, or a warning and auto", () => {
  assert.deepEqual(resolveConfig(undefined, {}).config.storage, { uploads: "auto", use: "local" });
  assert.deepEqual(resolveConfig(file, VERCEL_PROD).config.storage, { uploads: "auto", use: "vercel-blob" });
  const s3 = { S3_BUCKET: "uploads", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };
  assert.deepEqual(resolveConfig({ storage: { uploads: "s3" } }, s3).config.storage, { uploads: "s3", use: "s3" });
  const bad = resolveConfig({ storage: { uploads: "dropbox" } }, {});
  assert.equal(bad.config.storage.uploads, "auto");
  assert.deepEqual(keys(bad.checks, "warn"), ["storage.uploads"]);
  assert.deepEqual(keys(resolveConfig({ storage: { bucket: "x" } }, {}).checks, "warn"), ["storage.bucket"]);
});

test("the checklist names the upload store and what it is missing", () => {
  const demo = resolveConfig({}, {}).config;
  assert.match(formatChecks(demo, checkConfig(demo, {})), /uploads: local/);

  const prod = resolveConfig({}, VERCEL_PROD);
  assert.match(formatChecks(prod.config, checkConfig(prod.config, VERCEL_PROD)), /uploads: vercel-blob/);

  const env = { ...READY, S3_BUCKET: "uploads", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: "wJalr-secret" };
  const s3 = resolveConfig({}, env).config;
  const checks = checkConfig(s3, env);
  assert.equal(checks.find((c) => c.key === "S3")?.level, "info");
  const text = formatChecks(s3, checks);
  assert.match(text, /uploads: s3/);
  assert.doesNotMatch(text, /wJalr-secret|AKIDEXAMPLE/);

  const half = { ...READY, S3_BUCKET: "uploads" };
  const off = resolveConfig({ storage: { uploads: "s3" } }, half).config;
  const offChecks = checkConfig(off, half);
  assert.deepEqual(keys(offChecks, "error"), ["S3"]);
  assert.match(formatChecks(off, offChecks), /uploads: off/);
});

test("tenancy: single by default; multi with an app role; bad values warn", () => {
  const plain = resolveConfig(undefined, {}).config;
  assert.equal(plain.tenancy, "single");
  assert.deepEqual(plain.database, { appRole: null });
  const cloud = resolveConfig({ tenancy: "multi", database: { appRole: "sterling_app" } }, {});
  assert.equal(cloud.config.tenancy, "multi");
  assert.equal(cloud.config.database.appRole, "sterling_app");
  assert.deepEqual(cloud.checks, []);
  const bad = resolveConfig({ tenancy: "many", database: { appRole: "x; drop" } }, {});
  assert.equal(bad.config.tenancy, "single");
  assert.equal(bad.config.database.appRole, null);
  assert.deepEqual(keys(bad.checks, "warn").sort(), ["database.appRole", "tenancy"]);
  // Multi mode without a role: warned at boot, since the owner and superusers skip row-level security.
  assert.ok(checkConfig(resolveConfig({ tenancy: "multi" }, {}).config, {}).some((c) => c.level === "warn" && c.key === "database.appRole"));
  assert.ok(!checkConfig(plain, {}).some((c) => c.key === "database.appRole" || c.key === "tenancy"));
});

test("ai.factCheck: on by default, false turns Draft for me's fact check off, anything else warns", () => {
  assert.equal(resolveConfig(undefined, {}).config.ai.factCheck, true);
  assert.equal(resolveConfig({ ai: { factCheck: false } }, {}).config.ai.factCheck, false);
  const odd = resolveConfig({ ai: { factCheck: "no" as unknown as boolean } }, {});
  assert.equal(odd.config.ai.factCheck, true);
  assert.ok(odd.checks.some((c) => c.key === "ai.factCheck"));
});
