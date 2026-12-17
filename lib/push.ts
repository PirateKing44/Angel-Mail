import "server-only";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { q } from "./db.ts";
import { config, secret } from "./config.ts";
import { allowedEmails } from "./auth.ts";
import { stillOwns } from "./accounts.ts";
import { mailboxFor } from "./mail.ts";
import { syncHistory } from "./learning.ts";
import { cancelAnswered, runDue } from "./reminders.ts";
import { errorLine } from "./schedule.ts";
import { log } from "./log.ts";
import { asSystem, withAccount } from "./scope.ts";
import { inboxAccount } from "./tenants.ts";
import {
  ACTIVE_WATCHES_SQL,
  CLAIM_PUSH_SQL,
  CLAIM_WATCH_SQL,
  DIRTY_SQL,
  ENQUEUE_SQL,
  FAIL_PUSH_SQL,
  FINISH_PUSH_SQL,
  GOOGLE_JWKS_URL,
  LINKED_INBOXES_SQL,
  SAVE_WATCH_SQL,
  STOPPED_WATCH_SQL,
  WATCHED_SQL,
  WATCH_FAILED_SQL,
  bearer,
  seenAlready,
  tokenMatches,
  verifyPushToken,
  type Checked,
  type GmailPush,
  type Push,
} from "./gmailpush.ts";

// Runs lib/gmailpush.ts: the watches, the check on each push, the queue and its worker. Nothing here
// runs unless config().gmailPush.on.

const claimer = () => `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;

async function gmail(account: string) {
  const { GmailProvider } = await import("./gmail.ts");
  return new GmailProvider(account);
}

// ---- Checking a push ----

// Google's keys, fetched once and cached (6 h; an unknown key id refetches at most once a minute).
function googleKeys(): JWTVerifyGetKey {
  const g = globalThis as unknown as { __smGoogleJwks?: JWTVerifyGetKey };
  g.__smGoogleJwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), { cacheMaxAge: 6 * 3600_000, cooldownDuration: 60_000, timeoutDuration: 5_000 });
  return g.__smGoogleJwks;
}

// Does this request come from our Pub/Sub subscription? OIDC: Google's token in Authorization.
// Token mode: the shared GMAIL_PUSH_TOKEN in `?token=`. Each mode accepts only its own proof.
export async function checkPushRequest(req: Request, push: GmailPush): Promise<Checked> {
  if (push.verify === "token") {
    return tokenMatches(new URL(req.url).searchParams.get("token"), secret("GMAIL_PUSH_TOKEN")) ? { ok: true } : { ok: false, why: "wrong token" };
  }
  if (push.verify !== "oidc" || !push.serviceAccount) return { ok: false, why: "push not set up" };
  return verifyPushToken(bearer(req.headers.get("authorization")), googleKeys(), { audience: push.audience, serviceAccount: push.serviceAccount });
}

// A checked push: marks the inbox dirty (one row per inbox, however many pushes). A push for an inbox
// we don't watch is dropped (answered 204, so Pub/Sub doesn't send it again).
// Pushes come from Google, not a sign-in: everything about one inbox runs in its account (F.4).
async function inInbox<T>(account: string, fn: () => Promise<T>): Promise<T | null> {
  const id = await inboxAccount(account);
  return id ? withAccount(id, fn) : null;
}

export async function pushReceived(p: Push): Promise<{ queued: boolean; pushes: number }> {
  return (await inInbox(p.account, () => received(p))) ?? { queued: false, pushes: 0 };
}

async function received(p: Push): Promise<{ queued: boolean; pushes: number }> {
  if (!(await q(WATCHED_SQL, [p.account])).length) {
    log.warn("gmail push for an inbox not watched", { account: p.account });
    return { queued: false, pushes: 0 };
  }
  const row = (await q<{ pushes: number }>(ENQUEUE_SQL, [p.account, p.historyId]))[0];
  return { queued: true, pushes: Number(row?.pushes || 1) };
}

// ---- The worker ----

// Whose inbox this is: the owner it belongs to, and every owner who linked it.
async function ownersOf(account: string): Promise<string[]> {
  const linked = await q<{ owner_email: string }>("select owner_email from account_links where account_email = $1", [account]);
  const out = new Set(linked.map((r) => r.owner_email));
  if (allowedEmails().includes(account)) out.add(account);
  return [...out];
}

export type Processed = { logged: number; cancelled: number; returned: number };

// What a push for this inbox sets off: the paths that already run on Inbox load and from the crons.
// The Gmail history read (action log) for every owner whose study has a history mark short of the
// push, reminders someone has answered cancelled, and the owner's due reminders brought back.
export async function processInbox(account: string, latest: string | null): Promise<Processed> {
  const out: Processed = { logged: 0, cancelled: 0, returned: 0 };
  const owners: string[] = [];
  for (const o of await ownersOf(account)) if (await stillOwns(o, account)) owners.push(o);
  if (!owners.length) return out;
  const box = await mailboxFor(owners[0], account);
  for (const owner of owners) {
    const mark = (await q<{ history_id: string | null }>("select history_id from mail_study where owner_email = $1 and account_email = $2", [owner, account]))[0]?.history_id;
    if (mark && !seenAlready(mark, latest)) out.logged += (await syncHistory(owner, account, box)).logged;
    out.cancelled += await cancelAnswered(owner, account);
    const due = await runDue({ owner, limit: 10 });
    out.returned += due.returned;
    out.cancelled += due.cancelled;
  }
  return out;
}

export type DrainResult = { inboxes: number; runs: number; failed: number; pushes: number } & Processed;

// Works through dirty inboxes (one, or the oldest few) within a time budget. Each run claims the
// inbox's row (one conditional update; a concurrent drain gets nothing and moves on), processes it,
// and finishes; if pushes came in meanwhile the row is still dirty and is claimed again while time
// is left. Whatever is left over waits for the next push, the runner or the daily task.
export async function drainPush(opts: { account?: string; budgetMs?: number } = {}): Promise<DrainResult> {
  const out: DrainResult = { inboxes: 0, runs: 0, failed: 0, pushes: 0, logged: 0, cancelled: 0, returned: 0 };
  if (!config().gmailPush.on) return out;
  const until = Date.now() + (opts.budgetMs ?? 25_000);
  const inboxes = opts.account ? [opts.account] : (await asSystem("gmail push", () => q<{ account_email: string }>(DIRTY_SQL, [25]))).map((r) => r.account_email);
  for (const account of inboxes) await inInbox(account, () => drainOne(account, until, out));
  return out;
}

async function drainOne(account: string, until: number, out: DrainResult): Promise<void> {
  let ran = false;
  while (Date.now() < until) {
    const me = claimer();
    const won = (await q<{ latest_history_id: string | null; pushes: number }>(CLAIM_PUSH_SQL, [account, me]))[0];
    if (!won) break;
    ran = true;
    out.runs++;
    out.pushes += Number(won.pushes || 0);
    const t0 = Date.now();
    try {
      const r = await processInbox(account, won.latest_history_id);
      out.logged += r.logged;
      out.cancelled += r.cancelled;
      out.returned += r.returned;
      const still = (await q<{ dirty: boolean }>(FINISH_PUSH_SQL, [account, me]))[0]?.dirty;
      log.info("gmail push processed", { account, pushes: Number(won.pushes || 0), ms: Date.now() - t0, ...r });
      if (!still) break;
    } catch (e) {
      out.failed++;
      log.error("gmail push failed", e, { account });
      await q(FAIL_PUSH_SQL, [account, me, errorLine(e)]).catch((e2) => log.error("gmail push record failed", e2, { account }));
      break;
    }
  }
  if (ran) out.inboxes++;
}

// The built-in runner looks every minute (lib/scheduler.ts tick); one drain at a time per process.
let draining = false;
export function pushTick(): void {
  if (draining || !config().gmailPush.on) return;
  draining = true;
  void drainPush({ budgetMs: 50_000 })
    .catch((e) => log.error("gmail push drain", e))
    .finally(() => (draining = false));
}

// ---- Watches ----

export type WatchOutcome = "renewed" | "skipped" | "failed";

// (Re)starts the inbox's watch when it is due (lib/gmailpush.ts CLAIM_WATCH_SQL), claimed first.
export async function watchInbox(account: string, topic: string): Promise<WatchOutcome> {
  return (await inInbox(account, () => watch(account, topic))) ?? "skipped";
}

async function watch(account: string, topic: string): Promise<WatchOutcome> {
  if (!(await q(CLAIM_WATCH_SQL, [account, topic])).length) return "skipped";
  try {
    const w = await (await gmail(account)).watch(topic);
    if (!w.expiration) throw new Error("Gmail answered the watch without an expiration");
    await q(SAVE_WATCH_SQL, [account, topic, w.historyId || null, w.expiration]);
    log.info("gmail watch renewed", { account, expires: new Date(w.expiration).toISOString() });
    return "renewed";
  } catch (e) {
    log.error("gmail watch failed", e, { account });
    await q(WATCH_FAILED_SQL, [account, errorLine(e)]).catch(() => undefined);
    return "failed";
  }
}

// Stops the inbox's watch at Gmail and marks it stopped. A stop Gmail refuses (a revoked token) is
// marked stopped all the same: the watch runs out within 7 days by itself.
export async function stopInbox(account: string): Promise<void> {
  try {
    await (await gmail(account)).stopWatch();
  } catch (e) {
    log.warn("gmail watch stop failed", { account, error: errorLine(e) });
  }
  await q(STOPPED_WATCH_SQL, [account]);
}

// The daily task: every linked inbox's watch renewed, watches of inboxes no longer linked stopped,
// and every watch stopped when push is switched off. Nothing to do (no rows) when push was never on.
export async function renewWatches(budgetMs = 120_000): Promise<{ on: boolean; inboxes: number; renewed: number; failed: number; stopped: number }> {
  const push = config().gmailPush;
  const until = Date.now() + budgetMs;
  const active = (await q<{ account_email: string }>(ACTIVE_WATCHES_SQL)).map((r) => r.account_email);
  let renewed = 0;
  let failed = 0;
  let stopped = 0;
  if (!push.on || !push.topic) {
    for (const a of active) if (Date.now() < until) (await stopInbox(a), stopped++);
    return { on: false, inboxes: 0, renewed, failed, stopped };
  }
  // Only inboxes someone who is still let in has (C13).
  const linked: string[] = [];
  for (const { email } of await q<{ email: string }>(LINKED_INBOXES_SQL, [allowedEmails()])) {
    for (const o of await ownersOf(email)) {
      if (!(await stillOwns(o, email))) continue;
      linked.push(email);
      break;
    }
  }
  for (const a of linked) {
    if (Date.now() >= until) break;
    const r = await watchInbox(a, push.topic);
    if (r === "renewed") renewed++;
    else if (r === "failed") failed++;
  }
  const keep = new Set(linked);
  for (const a of active) if (!keep.has(a) && Date.now() < until) (await stopInbox(a), stopped++);
  return { on: true, inboxes: linked.length, renewed, failed, stopped };
}

// Opening the Inbox starts a watch for an inbox that has none yet (a newly linked one) instead of
// waiting for the daily task; at most every 10 minutes per inbox, after the response.
const lastLook = new Map<string, number>();
export async function watchSoon(account: string): Promise<void> {
  const push = config().gmailPush;
  if (!push.on || !push.topic) return;
  if (Date.now() - (lastLook.get(account) || 0) < 600_000) return;
  lastLook.set(account, Date.now());
  await watchInbox(account, push.topic).catch((e) => log.error("gmail watch", e, { account }));
}
