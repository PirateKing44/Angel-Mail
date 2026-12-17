// The first-run setup page, /setup (roadmap M3.3, docs/OPEN-SOURCE-PLAN.md 4.3). Pure and tested
// (test/setup.test.ts): who may see it, the steps and whether each is done, the lines to copy, the
// one file it may write, and the route itself with its outside parts passed in (lib/setupserver.ts
// binds them; app/api/setup/route.ts and app/setup/page.tsx use them). Shared with the client
// (components/SetupWizard.tsx), so nothing here touches node or the database.
//
// The rules:
// - Shown while the server isn't set up (no Google client, no session secret, or nobody allowed to
//   sign in; an edition that takes sign-ups, the cloud with its invites, counts as someone allowed).
//   Once it is, only a signed-in owner reaches it: the page sends everyone else to sign-in, the API
//   answers 404.
// - It writes nothing secret anywhere. Secrets (SESSION_SECRET, ENCRYPTION_KEY, CRON_SECRET) are
//   generated in the browser for the person to paste into env themselves; the server never sees
//   them, and the Google client secret is never typed into the page.
// - The non-secret lines (APP_URL, GOOGLE_CLIENT_ID, ALLOWED_EMAILS, ALLOWED_DOMAINS) are shown to
//   copy. Only on a dev server on this computer (not Vercel, not a production server or Docker) may
//   the page write them into .env.local, after a button press, with the setup code the server
//   printed at start-up (so nobody else on the network can).
// - A server with nothing set up shows this page, never a demo mailbox (lib/config.ts isDemoEnv,
//   SELF.1).
import type { Check } from "./config.ts";
import { GOOGLE_APIS, GOOGLE_SCOPES, hasAnyone, readAllowList, redirectUriFor, soleOwner } from "./signin.ts";

type Env = Record<string, string | undefined>;

export type Platform = "vercel" | "docker" | "local" | "server";

// Where this server runs. SM_DOCKER=1 is set by the Dockerfile.
export function platformOf(env: Env): Platform {
  if (env.VERCEL) return "vercel";
  if (env.SM_DOCKER === "1") return "docker";
  return env.NODE_ENV === "production" ? "server" : "local";
}

// Only a dev server on this computer may write .env.local.
export function canWriteEnv(env: Env): boolean {
  return platformOf(env) === "local";
}

export const ENV_FILE = ".env.local";

// ---- Set up or not ----

export type SetupStatus = { configured: boolean; missing: ("GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "SESSION_SECRET" | "ALLOWED_EMAILS")[] };

const has = (env: Env, k: string) => !!env[k]?.trim();

// Who may sign in: one person, unless each has an account of their own (lib/signin.ts soleOwner).
const whoMay = (env: Env, several: boolean) => (several ? readAllowList(env) : soleOwner(readAllowList(env)));

// The three things nobody can sign in without: a Google client, a session secret, and someone allowed.
// `signUps`: the edition takes new sign-ups (lib/edition.ts signIn.signUp(), the cloud's invites), so
// nobody needs to be listed in ALLOWED_EMAILS; a self-hosted copy passes false.
// `several`: tenancy multi.
export function setupStatus(env: Env, signUps = false, several = false): SetupStatus {
  const missing: SetupStatus["missing"] = [];
  if (!has(env, "GOOGLE_CLIENT_ID")) missing.push("GOOGLE_CLIENT_ID");
  if (!has(env, "GOOGLE_CLIENT_SECRET")) missing.push("GOOGLE_CLIENT_SECRET");
  if ((env.SESSION_SECRET?.trim().length ?? 0) < 32) missing.push("SESSION_SECRET");
  if (!signUps && !hasAnyone(whoMay(env, several))) missing.push("ALLOWED_EMAILS");
  return { configured: missing.length === 0, missing };
}

export type Gate = "open" | "owner" | "refused";

// Who may see /setup: anyone while the server isn't set up, then only a signed-in owner.
export function setupGate(status: SetupStatus, signedIn: string | null): Gate {
  if (!status.configured) return "open";
  return signedIn ? "owner" : "refused";
}

// ---- The address ----

// Where the page was opened, from the request (a proxy's x-forwarded-* first).
export function originOf(url: string, headers: { get(name: string): string | null }): string {
  const u = new URL(url);
  const host = headers.get("x-forwarded-host")?.split(",")[0].trim() || headers.get("host") || u.host;
  const proto = headers.get("x-forwarded-proto")?.split(",")[0].trim() || u.protocol.replace(":", "");
  try {
    return new URL(`${proto === "https" ? "https" : "http"}://${host}`).origin;
  } catch {
    return u.origin;
  }
}

const isLocalHost = (origin: string) => {
  const h = new URL(origin).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
};

// What is wrong with the address Google will send people back to.
export function urlNotes(appUrl: string, appUrlSet: boolean, origin: string, platform: Platform): string[] {
  const notes: string[] = [];
  if (origin !== appUrl) {
    notes.push(
      appUrlSet
        ? `You opened this page at ${origin}, but APP_URL is ${appUrl}. Google sends people back to APP_URL, so set APP_URL=${origin} if this is the address you use.`
        : `APP_URL isn't set, so the server assumes ${appUrl}. You opened this page at ${origin}: set APP_URL=${origin}.`,
    );
  }
  const url = appUrlSet ? appUrl : origin;
  if (platform !== "local" && url.startsWith("http://") && !isLocalHost(url)) {
    notes.push(`${url} is plain http. Google only accepts http for localhost; put the server behind https (a proxy such as Caddy, or your host's TLS).`);
  }
  return notes;
}

// ---- What the page shows ----

export type StepId = "google" | "secrets" | "access" | "ai" | "storage";

export const STEPS: { id: StepId; title: string }[] = [
  { id: "google", title: "Google client" },
  { id: "secrets", title: "Secrets" },
  { id: "access", title: "Who may sign in" },
  { id: "ai", title: "AI" },
  { id: "storage", title: "Storage and scheduled tasks" },
];

// What the server knows, gathered by lib/setupserver.ts. Never a secret's value or an address list:
// a stranger sees this page on a server that isn't set up yet.
export type SetupFacts = {
  several?: boolean; // tenancy multi: more than one person, each with an account of their own
  appName: string;
  appUrl: string;
  checks: Check[];
  engines: Record<string, boolean>;
  storage: string;
  runner: { on: boolean; why: string };
  database: "postgres" | "embedded";
  demo: boolean;
  // The edition takes sign-ups (lib/edition.ts signIn.signUp() isn't null): ALLOWED_EMAILS is optional.
  signUps?: boolean;
};

export type SetupState = {
  gate: "open" | "owner";
  configured: boolean;
  platform: Platform;
  demo: boolean;
  appName: string;
  appUrl: string;
  appUrlSet: boolean;
  origin: string;
  redirectUri: string;
  urlNotes: string[];
  scopes: string[];
  apis: string[];
  google: { clientId: boolean; clientSecret: boolean };
  secrets: { session: "ok" | "short" | "missing"; encryptionKey: boolean; cronSecret: boolean };
  access: { emails: number; domains: number; refused: { domain: string; why: string }[]; signUps: boolean };
  ai: { anthropicKey: boolean; openaiKey: boolean; engines: Record<string, boolean> };
  storage: { uploads: string; database: "postgres" | "embedded"; runner: { on: boolean; why: string } };
  checks: Check[];
  canWrite: boolean;
  steps: { id: StepId; title: string; done: boolean }[];
};

// Checks that belong to step 5 (storage, database, scheduled tasks).
const STORAGE_KEYS = /^(S3|BLOB_READ_WRITE_TOKEN|storage\.uploads|DATABASE_URL|CRON_SECRET)$/;

export function buildState(env: Env, facts: SetupFacts, origin: string, gate: "open" | "owner"): SetupState {
  const platform = platformOf(env);
  const signUps = !!facts.signUps;
  const status = setupStatus(env, signUps, !!facts.several);
  const appUrlSet = has(env, "APP_URL");
  const session = env.SESSION_SECRET?.trim() ?? "";
  const allow = readAllowList(env);
  const storageErrors = facts.checks.some((c) => c.level === "error" && STORAGE_KEYS.test(c.key));
  const done: Record<StepId, boolean> = {
    google: has(env, "GOOGLE_CLIENT_ID") && has(env, "GOOGLE_CLIENT_SECRET"),
    secrets: session.length >= 32,
    access: signUps || hasAnyone(whoMay(env, !!facts.several)),
    ai: true,
    storage: !storageErrors,
  };
  return {
    gate,
    configured: status.configured,
    platform,
    demo: facts.demo,
    appName: facts.appName,
    appUrl: facts.appUrl,
    appUrlSet,
    origin,
    redirectUri: redirectUriFor(appUrlSet ? facts.appUrl : origin),
    urlNotes: urlNotes(facts.appUrl, appUrlSet, origin, platform),
    scopes: [...GOOGLE_SCOPES],
    apis: [...GOOGLE_APIS],
    google: { clientId: has(env, "GOOGLE_CLIENT_ID"), clientSecret: has(env, "GOOGLE_CLIENT_SECRET") },
    secrets: { session: !session ? "missing" : session.length < 32 ? "short" : "ok", encryptionKey: has(env, "ENCRYPTION_KEY"), cronSecret: has(env, "CRON_SECRET") },
    access: { emails: allow.emails.length, domains: allow.domains.length, refused: allow.refused, signUps },
    ai: { anthropicKey: has(env, "ANTHROPIC_API_KEY"), openaiKey: has(env, "OPENAI_API_KEY"), engines: facts.engines },
    storage: { uploads: facts.storage, database: facts.database, runner: facts.runner },
    checks: facts.checks,
    canWrite: canWriteEnv(env),
    steps: STEPS.map((s) => ({ ...s, done: done[s.id] })),
  };
}

// ---- The values the page collects ----

// The only keys the page writes or prints with a value: none of them is a secret.
export const WRITABLE = ["APP_URL", "GOOGLE_CLIENT_ID", "ALLOWED_EMAILS", "ALLOWED_DOMAINS"] as const;
export type WritableKey = (typeof WRITABLE)[number];
// Secrets the page names (to paste, or generated in the browser) but never holds.
export const SECRET_LINES = ["GOOGLE_CLIENT_SECRET", "SESSION_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"] as const;

export type SetupValues = { appUrl?: string; clientId?: string; emails?: string; domains?: string };

const CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export function looksLikeClientId(v: string): boolean {
  return CLIENT_ID.test(v.trim());
}

// What was typed → env values, and what is wrong with it. An empty field is left out.
export function cleanValues(v: SetupValues): { values: Partial<Record<WritableKey, string>>; problems: string[] } {
  const values: Partial<Record<WritableKey, string>> = {};
  const problems: string[] = [];
  const appUrl = (v.appUrl || "").trim();
  if (appUrl) {
    try {
      const u = new URL(appUrl);
      if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) throw new Error();
      values.APP_URL = u.origin;
    } catch {
      problems.push("The address should look like https://mail.example.com (or http://localhost:3400).");
    }
  }
  const clientId = (v.clientId || "").trim();
  if (clientId) {
    if (looksLikeClientId(clientId)) values.GOOGLE_CLIENT_ID = clientId;
    else problems.push("The client ID ends in .apps.googleusercontent.com (Google shows it under Clients). The client secret is the other value: that one goes in env yourself.");
  }
  const emails = (v.emails || "")
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (emails.length) {
    const bad = emails.filter((e) => !EMAIL.test(e));
    if (bad.length) problems.push(`Not an email address: ${bad.join(", ")}.`);
    else values.ALLOWED_EMAILS = [...new Set(emails)].join(",");
  }
  const domains = (v.domains || "").trim();
  if (domains) {
    const read = readAllowList({ ALLOWED_DOMAINS: domains.split(/[\s,;]+/).join(",") });
    for (const r of read.refused) problems.push(`${r.domain}: ${r.why}.`);
    if (!read.refused.length && read.domains.length) values.ALLOWED_DOMAINS = read.domains.join(",");
  }
  return { values, problems };
}

// The lines to paste. `secrets` are values the browser generated (shown, never sent); a secret with
// no value gets a note to fill it in.
export function envLines(values: Partial<Record<WritableKey, string>>, secrets: Partial<Record<(typeof SECRET_LINES)[number], string>> = {}): string {
  const out: string[] = [];
  for (const k of WRITABLE) if (values[k]) out.push(`${k}=${values[k]}`);
  out.push(`GOOGLE_CLIENT_SECRET=${secrets.GOOGLE_CLIENT_SECRET || ""}${secrets.GOOGLE_CLIENT_SECRET ? "" : "   # paste the client secret Google showed you"}`);
  for (const k of ["SESSION_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"] as const) if (secrets[k]) out.push(`${k}=${secrets[k]}`);
  return out.join("\n");
}

// The same for Vercel: one `vercel env add` per variable (it asks for the value, so no secret ends
// up in shell history), then a redeploy.
export function vercelLines(values: Partial<Record<WritableKey, string>>, secrets: readonly string[] = ["GOOGLE_CLIENT_SECRET", "SESSION_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"]): string {
  const out: string[] = [];
  for (const k of WRITABLE) if (values[k]) out.push(`printf '%s' '${values[k]}' | vercel env add ${k} production`);
  for (const k of secrets) out.push(`vercel env add ${k} production`);
  out.push("vercel deploy --prod");
  return out.join("\n");
}

// .env.local with `values` set: a line already there is replaced in place (later duplicates go),
// the rest is appended. Comments and every other line stay as they were. Only WRITABLE keys.
export function mergeEnvFile(text: string, values: Partial<Record<WritableKey, string>>): string {
  const keys = Object.keys(values) as WritableKey[];
  for (const k of keys) {
    if (!(WRITABLE as readonly string[]).includes(k)) throw new Error(`${k} can't be written from /setup`);
    if (/[\r\n"'`$\\#\s]/.test(values[k] || "")) throw new Error(`${k} has a character an env file can't hold here`);
  }
  const seen = new Set<string>();
  const lines = text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const k = m?.[1] as WritableKey | undefined;
    if (k && keys.includes(k)) {
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(`${k}=${values[k]}`);
    } else out.push(line);
  }
  const added = keys.filter((k) => !seen.has(k));
  if (added.length) {
    if (out.length && out[out.length - 1].trim() !== "") out.push("");
    out.push(`# Written by /setup on ${new Date().toISOString().slice(0, 10)}`);
    for (const k of added) out.push(`${k}=${values[k]}`);
  }
  return `${out.join("\n")}\n`;
}

// ---- The setup code ----

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

// The code that lets the page write .env.local: random per server process (Web Crypto, so this file
// stays free of node imports), printed at start-up by instrumentation.ts. On globalThis so the
// start-up hook and the route share one.
export function setupCode(): string {
  const g = globalThis as unknown as { __smSetupCode?: string };
  if (!g.__smSetupCode) {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
    g.__smSetupCode = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
  }
  return g.__smSetupCode;
}

// Compared without an early exit, so its length is the only thing timing can tell.
export function codeMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string" || !expected) return false;
  const a = given.trim().toLowerCase();
  if (a.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// The line printed at start-up while the server isn't set up (instrumentation.ts), or null.
export function setupLine(env: Env, appUrl: string, code: string, demo: boolean, signUps = false, several = false): string | null {
  if (setupStatus(env, signUps, several).configured) return null;
  const at = `${appUrl.replace(/\/$/, "")}/setup`;
  if (canWriteEnv(env)) return `${demo ? "To connect Gmail" : "To finish setting up"}, open ${at}?code=${code} (setup code ${code}).`;
  return `Not set up yet: open ${at} to finish.`;
}

// ---- The route ----

export type SetupDeps = {
  env: Env;
  signedIn(): Promise<string | null>;
  facts(): SetupFacts;
  code(): string;
  readEnvFile(): Promise<string>;
  writeEnvFile(text: string): Promise<void>;
};

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

// GET: the state, for the page and its Re-check button. POST { code, values }: writes the
// non-secret lines to .env.local on a dev server. Both answer 404 on a set-up server unless the owner
// is signed in.
export async function handleSetup(req: Request, deps: SetupDeps): Promise<Response> {
  const facts = deps.facts();
  const gate = setupGate(setupStatus(deps.env, !!facts.signUps, !!facts.several), await deps.signedIn());
  if (gate === "refused") return json({ error: "Not found" }, 404);
  const origin = originOf(req.url, req.headers);
  if (req.method === "GET") return json(buildState(deps.env, facts, origin, gate));
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  if (!canWriteEnv(deps.env)) {
    return json({ error: "This server's settings live in its environment (Vercel env, Docker's .env, or your process manager). Copy the lines instead." }, 403);
  }
  const from = req.headers.get("origin");
  if (from && from !== origin) return json({ error: "Wrong origin" }, 403);
  let body: { code?: unknown; values?: SetupValues };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: "Send JSON" }, 400);
  }
  if (!codeMatches(body.code, deps.code())) {
    return json({ error: "The setup code doesn't match. It is printed in the terminal where the server started (\"setup code …\")." }, 403);
  }
  const { values, problems } = cleanValues(body.values || {});
  if (problems.length) return json({ error: problems.join(" ") }, 400);
  if (!Object.keys(values).length) return json({ error: "Nothing to write yet: fill in a field first." }, 400);
  await deps.writeEnvFile(mergeEnvFile(await deps.readEnvFile(), values));
  return json({ ok: true, file: ENV_FILE, written: Object.keys(values) });
}
