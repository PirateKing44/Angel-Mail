// Structured logs (docs/OPEN-SOURCE-PLAN.md 5.4, roadmap F.8): one JSON line per event, with the
// level, a short event name, ids and timings. Server code logs through here, never console directly
// (test/log.test.ts scans for it). Everything passes through redact() first, so a log line never
// carries a token, a key, a cookie, the session secret, an email's text or a full address:
// - by key: a field named like a secret (token, secret, authorization, cookie, key, password, *_enc,
//   *_hash) or like mail content (body, html, text, snippet, subject, payload, prompt, …) is dropped;
// - by shape: our tokens (smt_, smw_, sma_, smr_, smo_, smc_), model keys (sk-…), Bearer values,
//   Google access and refresh tokens, JWTs, database URLs and our cookies are cut out of any string;
// - by value: the secrets set in env (lib/config.ts SECRETS) are cut out wherever they appear;
// - addresses keep their first letter and domain (a…@example.com): enough to tell inboxes apart.
// Pure apart from log.* writing to stdout/stderr, so the redaction is tested.
import { SECRETS } from "./config.ts";

export type Level = "info" | "warn" | "error";
export type Fields = Record<string, unknown>;

const R = "[redacted]";

// Field names whose value is never logged.
const SECRET_KEY = /authorization|cookie|token|secret|password|passwd|api[_-]?key|^key$|_key$|_enc$|_hash$|credential|refresh|session/i;
const CONTENT_KEY = /^(body|html|text|plain|snippet|subject|content|payload|final_payload|prompt|system|notes?|raw|mime|draft|history|input|thread|messages?)$/i;
// Ids stay (tokenId, worker_id, …): they name a row, they don't open anything.
const ID_KEY = /(^|_)id$|Id$|Ids$|_ids$/;

// Shapes of secrets inside any string.
const SHAPES: [RegExp, string][] = [
  [/\b(sm[twaroc]_)[A-Za-z0-9_-]{6,}/g, `$1${R}`],
  [/\bsk-[A-Za-z0-9_-]{6,}/g, `sk-${R}`],
  [/\bBearer\s+[^\s"',;]+/gi, `Bearer ${R}`],
  [/\bya29\.[A-Za-z0-9._-]+/g, `ya29.${R}`],
  [/\b1\/\/[A-Za-z0-9._-]{10,}/g, `1//${R}`],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, R],
  [/\bGOCSPX-[A-Za-z0-9_-]+/g, R],
  [/\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{10,}/g, R],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, R],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9._-]+/g, R],
  [/\b(postgres(?:ql)?|mysql|redis):\/\/[^\s"'<>]+/gi, `$1://${R}`],
  [/\b(sm_session|sm_owner|sm_oauth_state|sm_oauth_mode|sm_link_ticket|sm_next)=[^;\s"']+/g, `$1=${R}`],
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)/g, R],
];

const EMAIL = /([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

// The secret values set in this environment (at least 8 characters, so "1" or "x" isn't cut everywhere).
export function envSecrets(env: Record<string, string | undefined> = process.env): string[] {
  return SECRETS.map((k) => env[k]?.trim() || "").filter((v) => v.length >= 8);
}

export function redactText(s: string, secrets: string[] = envSecrets()): string {
  let out = s;
  for (const v of secrets) if (out.includes(v)) out = out.split(v).join(R);
  for (const [re, to] of SHAPES) out = out.replace(re, to);
  return out.replace(EMAIL, "$1…@$2");
}

function errorFields(e: Error, secrets: string[], depth: number): Fields {
  const out: Fields = { name: e.name, message: redactText(e.message, secrets) };
  const status = (e as { status?: unknown }).status;
  if (typeof status === "number") out.status = status;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") out.code = code;
  if (e.stack) out.stack = redactText(e.stack.split("\n").slice(1, 7).map((l) => l.trim()).join(" | "), secrets);
  if (e.cause !== undefined && depth < 3) out.cause = redact(e.cause, secrets, depth + 1);
  return out;
}

// Any value, made safe to log. Depth and size are capped so a big object can't flood the logs.
export function redact(v: unknown, secrets: string[] = envSecrets(), depth = 0): unknown {
  if (v == null || typeof v === "boolean" || typeof v === "number") return v;
  if (typeof v === "string") return redactText(v.length > 2000 ? `${v.slice(0, 2000)}…` : v, secrets);
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Error) return errorFields(v, secrets, depth);
  if (v instanceof Date) return v.toISOString();
  if (depth > 4) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, secrets, depth + 1));
  if (typeof v === "object") {
    const out: Fields = {};
    for (const [k, x] of Object.entries(v as Fields).slice(0, 50)) {
      out[redactText(k, secrets)] = !ID_KEY.test(k) && (SECRET_KEY.test(k) || CONTENT_KEY.test(k)) ? R : redact(x, secrets, depth + 1);
    }
    return out;
  }
  return String(v);
}

// One log line: time, level, event, then the fields (an `error` field may be any thrown value).
export function logLine(level: Level, event: string, fields: Fields = {}, now = Date.now(), secrets: string[] = envSecrets()): string {
  const safe = redact(fields, secrets) as Fields;
  return JSON.stringify({ t: new Date(now).toISOString(), level, event: redactText(event, secrets), ...safe });
}

// Milliseconds since `start`, for timings: log.info("cron reminders", { ms: since(t0) }).
export const since = (start: number) => Date.now() - start;

function write(level: Level, event: string, fields?: Fields) {
  const line = logLine(level, event, fields);
  if (level === "info") process.stdout.write(`${line}\n`);
  else process.stderr.write(`${line}\n`);
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  // `error` is whatever was thrown; it is logged as name, message, status and a short stack.
  error: (event: string, error?: unknown, fields?: Fields) => write("error", event, error === undefined ? fields : { ...fields, error }),
};
