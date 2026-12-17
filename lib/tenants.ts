import "server-only";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { currentEmail } from "./auth.ts";
import { config } from "./config.ts";
import { asSystem, withAccount } from "./scope.ts";
import { log } from "./log.ts";
import { DEFAULT_ACCOUNT, JOIN_SQL, MEMBERS_SQL, MEMBER_SQL, NEW_ACCOUNT_SQL, type DbScope } from "./tenancy.ts";

// Which account a sign-in belongs to (roadmap F.4, lib/tenancy.ts). Single mode: always the one
// account, with no query. Multi mode: account_members, read across accounts and kept for a minute per
// server; the first sign-in of an owner who has none makes their account.

const KEEP_MS = 60_000;
const known = new Map<string, { account: string; at: number }>();

const multi = () => config().tenancy === "multi";

export async function accountOf(owner: string): Promise<string> {
  if (!multi()) return DEFAULT_ACCOUNT;
  const hit = known.get(owner);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.account;
  const read = async () => (await asSystem("membership", () => q<{ account_id: string }>(MEMBER_SQL, [owner])))[0]?.account_id;
  let account = await read();
  if (!account) {
    const made = await asSystem("new account", () => q<{ account_id: string }>(NEW_ACCOUNT_SQL, [owner, `acct_${randomBytes(9).toString("base64url")}`]));
    // Nothing back: another sign-in of the same owner joined first; theirs is the account.
    account = made[0]?.account_id ?? (await read());
  }
  if (!account) throw new Error("No account for this sign-in");
  known.set(owner, { account, at: Date.now() });
  return account;
}

// At sign-in: single mode records the owner as a member of the one account (one statement, at sign-in
// only); multi mode finds or makes theirs.
export async function joinAccount(owner: string): Promise<string> {
  if (multi()) return accountOf(owner);
  // Only a record here: a sign-in never fails on it.
  await q(JOIN_SQL, [owner, DEFAULT_ACCOUNT]).catch((e) => log.warn("account join", { error: e instanceof Error ? e.message : String(e) }));
  return DEFAULT_ACCOUNT;
}

// Runs fn in `owner`'s account. With no owner (a sign-in that isn't allowed), single mode runs it as
// before and multi mode skips it: nothing is written for nobody.
export async function forOwner<T>(owner: string | null | undefined, fn: () => Promise<T>): Promise<T | undefined> {
  if (owner) return withAccount(await accountOf(owner), fn);
  if (!multi()) return fn();
  return undefined;
}

// Whether the owner is the only sign-in in their account (Delete my account takes the account's shared
// rows then). Single mode decides from ALLOWED_EMAILS, as before (lib/accountdata.ts).
export async function aloneInAccount(account: string): Promise<boolean> {
  const r = await q<{ n: number }>(MEMBERS_SQL, [account]);
  return Number(r[0]?.n ?? 0) <= 1;
}

// The account an inbox is kept in (google_accounts), for work that starts from the inbox rather than a
// sign-in (Gmail push). Single mode: the one account, with no query.
export async function inboxAccount(email: string): Promise<string | null> {
  if (!multi()) return DEFAULT_ACCOUNT;
  const r = await asSystem("inbox account", () => q<{ account_id: string }>("select account_id from google_accounts where email = $1", [email]));
  return r[0]?.account_id ?? null;
}

export const forgetMember = (owner: string) => known.delete(owner);

// q() in multi mode with no named scope: the account of the session this request is signed in with.
// Outside a request, or without a session, there is none, and the statement is refused.
export async function requestScope(): Promise<DbScope> {
  const owner = await currentEmail().catch(() => null);
  if (!owner) throw new Error("[db] no account for this statement: not signed in, and no withAccount/asSystem around it (lib/scope.ts)");
  return { account: await accountOf(owner) };
}
