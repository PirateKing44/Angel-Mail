// Gmail push (roadmap M4.4): Gmail tells us an inbox changed through Google Cloud Pub/Sub instead of
// the app finding out on the next Inbox load or cron. Off unless configured (angel.config.ts
// `providers.gmail.push` or env GMAIL_PUSH_TOPIC plus a way to check the pushes), so a copy without
// Pub/Sub behaves exactly as before.
// - Each linked inbox is watched (Gmail `users.watch`, label INBOX) on the configured topic; the
//   watch lasts 7 days and is renewed every day (the `gmailpush` scheduled task, lib/schedule.ts).
// - Pub/Sub pushes to /api/push/gmail. A push is believed only when it carries Google's OIDC token
//   for the configured service account and audience, or (when configured for it) the shared token
//   in the push URL. Its body is read for two things only: the inbox address and the historyId.
// - A push marks the inbox "dirty since historyId" in `push_queue`: many pushes for one inbox are
//   one row. Whoever claims the row (one conditional update, N8) runs the existing paths for that
//   inbox: the Gmail history read and action log (lib/learning.ts syncHistory) and the reminder
//   checks (lib/reminders.ts cancelAnswered, runDue). No new behaviour, only sooner.
// Pure and tested (test/gmailpush.test.ts): the settings, the body, the token check, the SQL.
// lib/push.ts runs it.
import { timingSafeEqual } from "node:crypto";
import { jwtVerify, type JWTVerifyGetKey } from "jose";

type Env = Record<string, string | undefined>;
type Problem = { level: "error" | "warn" | "info"; key: string; message: string };

export const PUSH_PATH = "/api/push/gmail";
// Google signs Pub/Sub's push tokens with the same keys as its other ID tokens.
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
// The account Gmail publishes from: it needs Pub/Sub Publisher on the topic (docs/REFERENCE.md).
export const GMAIL_PUBLISHER = "gmail-api-push@system.gserviceaccount.com";

export type Verify = "oidc" | "token";
export type GmailPush = {
  on: boolean;
  // projects/<project>/topics/<topic>
  topic: string | null;
  verify: Verify | null;
  // What the OIDC token's `aud` must be: the push endpoint's URL unless set.
  audience: string;
  // The service account the Pub/Sub subscription signs its pushes as (OIDC).
  serviceAccount: string | null;
  // Where the subscription pushes to (without the token).
  endpoint: string;
};

export const PUSH_OFF = (appUrl: string): GmailPush => ({
  on: false,
  topic: null,
  verify: null,
  audience: `${appUrl}${PUSH_PATH}`,
  serviceAccount: null,
  endpoint: `${appUrl}${PUSH_PATH}`,
});

const TOPIC = /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/;
const EMAIL = /^[^\s@]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// The shared token sits in the push URL, so URL-safe characters only, and long enough to guess at never.
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

// angel.config.ts `providers.gmail.push` (topic, verify, audience, serviceAccount) and env
// (GMAIL_PUSH_TOPIC, GMAIL_PUSH_VERIFY, GMAIL_PUSH_AUDIENCE, GMAIL_PUSH_SERVICE_ACCOUNT, and the
// secret GMAIL_PUSH_TOKEN, env only) → the push settings. The file wins over env for each field.
// Nothing set: off, and nothing to report. Set but incomplete: off, and the boot check says why.
export function resolveGmailPush(raw: unknown, env: Env, appUrl: string, opts: { demo: boolean; gmail: boolean }): { push: GmailPush; problems: Problem[] } {
  const off = PUSH_OFF(appUrl);
  const problems: Problem[] = [];
  const f = isRecord(raw) ? raw : {};
  if (raw !== undefined && !isRecord(raw)) problems.push({ level: "warn", key: "providers.gmail.push", message: "providers.gmail.push should be an object ({ topic, verify, serviceAccount }); ignored." });
  const topic = text(f.topic) ?? text(env.GMAIL_PUSH_TOPIC);
  const verifyGiven = text(f.verify) ?? text(env.GMAIL_PUSH_VERIFY);
  const audienceGiven = text(f.audience) ?? text(env.GMAIL_PUSH_AUDIENCE);
  const serviceAccount = (text(f.serviceAccount) ?? text(env.GMAIL_PUSH_SERVICE_ACCOUNT))?.toLowerCase() ?? null;
  const token = text(env.GMAIL_PUSH_TOKEN);
  const anything = topic || verifyGiven || audienceGiven || serviceAccount || token;
  if (!anything) return { push: off, problems };

  const bad = (key: string, message: string) => (problems.push({ level: "error", key, message: `${message} Gmail push stays off.` }), { push: off, problems });
  if (opts.demo) {
    problems.push({ level: "info", key: "GMAIL_PUSH_TOPIC", message: "Gmail push settings are ignored in the demo mailbox." });
    return { push: off, problems };
  }
  if (!opts.gmail) {
    problems.push({ level: "warn", key: "providers.gmail.push", message: "Gmail push is set up but providers.gmail is off; push stays off." });
    return { push: off, problems };
  }
  if (!topic) return bad("GMAIL_PUSH_TOPIC", "Gmail push needs a topic: GMAIL_PUSH_TOPIC=projects/<project>/topics/<topic> (docs/REFERENCE.md, Gmail push).");
  if (!TOPIC.test(topic)) return bad("GMAIL_PUSH_TOPIC", `GMAIL_PUSH_TOPIC should look like projects/<project>/topics/<topic> (now ${topic}).`);
  if (serviceAccount && !EMAIL.test(serviceAccount)) return bad("GMAIL_PUSH_SERVICE_ACCOUNT", "GMAIL_PUSH_SERVICE_ACCOUNT should be the service account's address (…@….iam.gserviceaccount.com).");

  let audience = off.audience;
  if (audienceGiven) {
    try {
      const u = new URL(audienceGiven);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
      audience = audienceGiven;
    } catch {
      return bad("GMAIL_PUSH_AUDIENCE", "GMAIL_PUSH_AUDIENCE should be the push endpoint's address (https://…/api/push/gmail).");
    }
  }

  let verify: Verify;
  if (verifyGiven === "oidc" || verifyGiven === "token") verify = verifyGiven;
  else if (verifyGiven) return bad("GMAIL_PUSH_VERIFY", `GMAIL_PUSH_VERIFY should be oidc or token (now ${verifyGiven}).`);
  else if (serviceAccount) verify = "oidc";
  else if (token) verify = "token";
  else return bad("GMAIL_PUSH_SERVICE_ACCOUNT", "Gmail push needs a way to check that pushes come from Pub/Sub: GMAIL_PUSH_SERVICE_ACCOUNT (OIDC, preferred) or GMAIL_PUSH_TOKEN.");

  if (verify === "oidc" && !serviceAccount) return bad("GMAIL_PUSH_SERVICE_ACCOUNT", "GMAIL_PUSH_VERIFY=oidc needs GMAIL_PUSH_SERVICE_ACCOUNT, the service account the push subscription signs as.");
  if (verify === "token" && !token) return bad("GMAIL_PUSH_TOKEN", "GMAIL_PUSH_VERIFY=token needs GMAIL_PUSH_TOKEN (32+ random URL-safe characters: openssl rand -hex 32).");
  if (verify === "token" && !TOKEN.test(token!)) return bad("GMAIL_PUSH_TOKEN", "GMAIL_PUSH_TOKEN should be 32–256 URL-safe characters (letters, digits, - and _): openssl rand -hex 32.");

  if (!appUrl.startsWith("https://")) {
    problems.push({ level: "warn", key: "GMAIL_PUSH_TOPIC", message: `Pub/Sub only pushes to a public https address, and APP_URL is ${appUrl}.` });
  }
  problems.push({
    level: "info",
    key: "GMAIL_PUSH_TOPIC",
    message: `Gmail push on: inboxes are watched on ${topic}; pushes to ${off.endpoint}${verify === "token" ? "?token=…" : ""} are checked by ${verify === "oidc" ? `Google's OIDC token for ${serviceAccount}` : "the shared token"}.`,
  });
  return { push: { on: true, topic, verify, audience, serviceAccount: verify === "oidc" ? serviceAccount : null, endpoint: off.endpoint }, problems };
}

// ---- Checking a push ----

export type Checked = { ok: true } | { ok: false; why: string };

// The OIDC token Pub/Sub puts in `Authorization: Bearer`: Google's signature (RS256, a key from
// Google's JWKS), issuer accounts.google.com, the configured audience, not expired (a minute of clock
// skew allowed), not issued in the future or over two hours ago, and issued for the
// configured service account with a verified address. `keys` is jose's key lookup (remote JWKS in the
// server, a local set in tests).
export async function verifyPushToken(
  token: string,
  keys: JWTVerifyGetKey,
  want: { audience: string; serviceAccount: string },
  now: Date = new Date(),
): Promise<Checked> {
  if (!token || token.split(".").length !== 3) return { ok: false, why: "no token" };
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: GOOGLE_ISSUERS,
      audience: want.audience,
      algorithms: ["RS256"],
      clockTolerance: 60,
      // Google's tokens last an hour; one older than two, or issued in the future, isn't Pub/Sub's.
      maxTokenAge: "2h",
      currentDate: now,
      requiredClaims: ["exp", "iat"],
    }));
  } catch (e) {
    // jose's codes ("jwt_expired", "jws_signature_verification_failed", …); a claim that doesn't match
    // is named ("aud claim", "iss claim"). Never the token itself.
    const { code = "", claim } = e as { code?: string; claim?: string };
    if (claim && code === "ERR_JWT_CLAIM_VALIDATION_FAILED") return { ok: false, why: `${claim} claim` };
    return { ok: false, why: code.replace(/^ERR_/, "").toLowerCase() || "bad token" };
  }
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (email !== want.serviceAccount.toLowerCase()) return { ok: false, why: "other service account" };
  if (payload.email_verified !== true) return { ok: false, why: "address not verified" };
  return { ok: true };
}

// The token mode: `?token=` in the push URL, compared in constant time.
export function tokenMatches(given: string | null | undefined, want: string | undefined): boolean {
  if (!want || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// `Authorization: Bearer <token>` → the token.
export function bearer(header: string | null): string {
  const m = /^Bearer\s+(\S+)$/i.exec((header || "").trim());
  return m ? m[1] : "";
}

// A push body bigger than this isn't Gmail's (its messages are about 200 bytes).
export const MAX_BODY = 16_384;

export type Push = { account: string; historyId: string };

// Pub/Sub's push body: { message: { data: base64 of {"emailAddress", "historyId"}, messageId, … },
// subscription }. Only the address and the historyId are read; anything else is ignored. null: not
// a Gmail notification.
export function parsePushBody(raw: string): Push | null {
  if (!raw || raw.length > MAX_BODY) return null;
  let data: unknown;
  try {
    const body = JSON.parse(raw) as { message?: { data?: unknown } };
    const b64 = body?.message?.data;
    if (typeof b64 !== "string" || b64.length > MAX_BODY) return null;
    data = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  const account = typeof data.emailAddress === "string" ? data.emailAddress.trim().toLowerCase() : "";
  const h = data.historyId;
  const historyId = typeof h === "number" && Number.isSafeInteger(h) ? String(h) : typeof h === "string" ? h.trim() : "";
  if (!EMAIL.test(account) || account.length > 254 || !isHistoryId(historyId)) return null;
  return { account, historyId };
}

// Gmail's historyIds are unsigned 64-bit numbers, sent as text.
export const isHistoryId = (s: string) => /^\d{1,20}$/.test(s) && s !== "0";

// Has the history read already got past this push? (the mark is at or after the pushed historyId)
export function seenAlready(mark: string | null | undefined, pushed: string | null | undefined): boolean {
  if (!mark || !pushed || !isHistoryId(mark) || !isHistoryId(pushed)) return false;
  return BigInt(mark) >= BigInt(pushed);
}

// ---- Tables and SQL ----

// How long a claim on an inbox's queue row or watch holds before someone else may take it over (the
// process that held it died or timed out).
export const CLAIM_MINUTES = 5;
// A watch is renewed when the last renewal is this old (the daily task always finds it due), or
// sooner if it expires within EXPIRY_MARGIN_HOURS, or the topic changed, or it was stopped.
export const RENEW_AFTER_HOURS = 20;
export const EXPIRY_MARGIN_HOURS = 48;
// A failed run waits before the next try: 30 s, doubling, at most an hour.
export const backoffSeconds = (tries: number) => Math.min(3600, 30 * 2 ** Math.max(0, tries - 1));

// Migration 5 (lib/migrations.ts).
export const PUSH_SCHEMA = `
create table if not exists gmail_watches (
  account_email text primary key,
  topic text not null,
  history_id text,
  expires_at timestamptz,
  renewed_at timestamptz,
  claimed_at timestamptz,
  stopped_at timestamptz,
  error text,
  updated_at timestamptz not null default now()
);

create table if not exists push_queue (
  account_email text primary key,
  since_history_id text,
  latest_history_id text,
  pushes integer not null default 0,
  version bigint not null default 0,
  dirty_at timestamptz,
  claimed_by text,
  claimed_at timestamptz,
  claimed_version bigint,
  tries integer not null default 0,
  not_before timestamptz,
  error text,
  processed_at timestamptz
);
create index if not exists push_queue_dirty on push_queue (dirty_at) where dirty_at is not null;
`;

const num = (col: string) => `${col}::numeric`;

// A push for $1 (inbox) at $2 (historyId). One row per inbox: a new row, or the dirty row's range
// widened (earliest since, latest seen), the count and version bumped. A clean row starts over.
// Returns the version and how many pushes the row now holds.
export const ENQUEUE_SQL = `insert into push_queue as p (account_email, since_history_id, latest_history_id, pushes, version, dirty_at)
  values ($1, $2, $2, 1, 1, now())
  on conflict (account_email) do update set
    since_history_id = case when p.dirty_at is null or p.since_history_id is null or ${num("excluded.since_history_id")} < ${num("p.since_history_id")}
      then excluded.since_history_id else p.since_history_id end,
    latest_history_id = case when p.latest_history_id is null or ${num("excluded.latest_history_id")} > ${num("p.latest_history_id")}
      then excluded.latest_history_id else p.latest_history_id end,
    pushes = case when p.dirty_at is null then 1 else p.pushes + 1 end,
    version = p.version + 1,
    dirty_at = coalesce(p.dirty_at, now())
  returning version, pushes`;

const CLAIMABLE = `dirty_at is not null
    and (claimed_at is null or claimed_at < now() - interval '${CLAIM_MINUTES} minutes')
    and (not_before is null or not_before <= now())`;

// $1 inbox, $2 claimer. The one conditional update that hands a dirty row to one claimer; everyone
// else gets nothing back. The version taken here says which pushes this run covers.
export const CLAIM_PUSH_SQL = `update push_queue set claimed_by = $2, claimed_at = now(), claimed_version = version, tries = tries + 1
  where account_email = $1 and ${CLAIMABLE}
  returning since_history_id, latest_history_id, pushes, version, tries`;

// Dirty rows waiting for a claimer, oldest first. $1 how many.
export const DIRTY_SQL = `select account_email from push_queue where ${CLAIMABLE} order by dirty_at limit $1`;

// $1 inbox, $2 claimer. Done: the row is clean unless a push came in while it ran (the version moved),
// in which case it stays dirty for the next run. Returns whether it is still dirty.
export const FINISH_PUSH_SQL = `update push_queue set claimed_by = null, claimed_at = null, tries = 0, error = null, not_before = null, processed_at = now(),
    dirty_at = case when version = claimed_version then null else dirty_at end,
    pushes = case when version = claimed_version then 0 else pushes end,
    since_history_id = case when version = claimed_version then null else since_history_id end
  where account_email = $1 and claimed_by = $2
  returning (dirty_at is not null) as dirty`;

// $1 inbox, $2 claimer, $3 error. Failed: stays dirty, tried again after the back-off.
export const FAIL_PUSH_SQL = `update push_queue set claimed_by = null, claimed_at = null, error = $3,
    not_before = now() + make_interval(secs => least(3600, 30 * power(2, greatest(tries, 1) - 1)))
  where account_email = $1 and claimed_by = $2`;

// $1 inbox, $2 topic. Claims the inbox's watch for (re)starting when it is due; nothing back when it
// isn't due or someone else is on it.
export const CLAIM_WATCH_SQL = `insert into gmail_watches as w (account_email, topic, claimed_at) values ($1, $2, now())
  on conflict (account_email) do update set claimed_at = now(), updated_at = now()
  where (w.claimed_at is null or w.claimed_at < now() - interval '${CLAIM_MINUTES} minutes')
    and (w.topic <> excluded.topic or w.stopped_at is not null or w.renewed_at is null
      or w.renewed_at < now() - interval '${RENEW_AFTER_HOURS} hours'
      or w.expires_at is null or w.expires_at < now() + interval '${EXPIRY_MARGIN_HOURS} hours')
  returning account_email`;

// $1 inbox, $2 topic, $3 historyId, $4 expiration (ms since the epoch, as Gmail gives it).
export const SAVE_WATCH_SQL = `update gmail_watches set topic = $2, history_id = $3, expires_at = to_timestamp($4::double precision / 1000),
    renewed_at = now(), claimed_at = null, stopped_at = null, error = null, updated_at = now()
  where account_email = $1`;

// $1 inbox, $2 error. The claim is let go; the next due check tries again.
export const WATCH_FAILED_SQL = `update gmail_watches set claimed_at = null, error = $2, updated_at = now() where account_email = $1`;

// $1 inbox. After `users.stop`.
export const STOPPED_WATCH_SQL = `update gmail_watches set stopped_at = now(), claimed_at = null, expires_at = null, error = null, updated_at = now()
  where account_email = $1`;

// Watches still running.
export const ACTIVE_WATCHES_SQL = `select account_email from gmail_watches where stopped_at is null`;

// The inboxes to watch: an owner's own inbox ($1, the addresses that may sign in) or one linked to an owner.
export const LINKED_INBOXES_SQL = `select g.email from google_accounts g
  where g.email = any($1::text[]) or exists (select 1 from account_links l where l.account_email = g.email)
  order by g.email`;

// Is this inbox watched? A push for an inbox we never watched is acknowledged and dropped.
export const WATCHED_SQL = `select 1 from gmail_watches where account_email = $1 and stopped_at is null`;
