import "server-only";
import { headers } from "next/headers";
import { q } from "./db.ts";
import { HttpError, isDemo, ownerAllowed, requireAccess, requireEmail } from "./auth.ts";
import { pickAccount } from "./attachments.ts";
import { edition } from "./editionserver.ts";
import { accountOf } from "./tenants.ts";
import { audit, ownerActor } from "./auditlog.ts";
import { forgetAccess } from "./google.ts";
import { WATCHED_SQL } from "./gmailpush.ts";
import { LINK_SQL, LINK_WITHIN_SQL, UNLINK_SQL, UNLINKED_TOKENS_SQL, mailboxLimitMessage } from "./mailboxes.ts";

// One signed-in owner (an ALLOWED_EMAILS address) can link more Google inboxes. Every mail request
// names the inbox it is for in the x-sm-account header; only the owner's own address and the
// inboxes linked to it are accepted.

export type Account = { email: string; name: string; primary: boolean };

export async function listAccounts(owner: string): Promise<Account[]> {
  const rows = await q<{ email: string; name: string | null }>(
    `select g.email, g.name from account_links l join google_accounts g on g.email = l.account_email
     where l.owner_email = $1 order by l.position, l.linked_at`,
    [owner],
  );
  const own = await q<{ name: string | null }>("select name from google_accounts where email = $1", [owner]);
  return [
    { email: owner, name: own[0]?.name || "", primary: true },
    ...rows.filter((r) => r.email !== owner).map((r) => ({ email: r.email, name: r.name || "", primary: false })),
  ];
}

// Links `account` to the owner, within the edition's mailbox limit (lib/edition.ts; none on a
// self-hosted copy), checked by the insert itself (lib/mailboxes.ts) rather than read first. Refused: the
// inbox's tokens just kept for it are let go again when nothing else in the account uses them, and the
// owner gets the reason.
export async function linkAccount(owner: string, account: string): Promise<void> {
  if (owner === account) return;
  const acct = await accountOf(owner);
  const limit = await edition().mailboxLimit(owner, acct);
  if (limit === null) {
    await q(LINK_SQL, [owner, account]);
    return;
  }
  const done = await q(LINK_WITHIN_SQL, [owner, account, limit, acct]);
  if (done.length) return;
  await q(UNLINKED_TOKENS_SQL, [account, acct, false]);
  await audit({ owner, actor: ownerActor(), action: "limit.refused", details: { bucket: "mailboxes", limit } });
  throw new HttpError(403, mailboxLimitMessage(limit));
}

// Removes an inbox: the app stops reading it at once (lib/mailboxes.ts UNLINK_SQL), and its Google
// tokens go too unless something else here still uses the inbox (another link, or its own sign-in).
export async function unlinkAccount(owner: string, account: string): Promise<void> {
  if (owner === account) return;
  const acct = await accountOf(owner);
  for (const sql of UNLINK_SQL) await q(sql, [owner, account]);
  forgetAccess(account);
  // Still someone's: linked by another owner, or the own inbox of someone who may still sign in.
  if ((await q("select 1 from account_links where account_email = $1 limit 1", [account])).length) return;
  if ((await q("select 1 from account_members where owner_email = $1", [account])).length && (await ownerAllowed(account))) return;
  // Gmail's push watch is stopped while there is still a token to stop it with. Best effort: a push for
  // an inbox nobody has is dropped anyway (lib/push.ts ownersOf).
  const watched = await q(WATCHED_SQL, [account]);
  if (watched.length) await (await import("./push.ts")).stopInbox(account).catch(() => undefined);
  await q(UNLINKED_TOKENS_SQL, [account, acct, true]);
  forgetAccess(account);
}

// May work that runs without the owner there still read this inbox for them? Only while they are let in
// (ownerAllowed) and the inbox is their own or still linked. Asked when the work runs, whatever its
// stored row says.
export async function stillOwns(owner: string, account: string): Promise<boolean> {
  if (isDemo()) return true;
  if (!(await ownerAllowed(owner))) return false;
  // Nor for an account that may not use the app now (the hosted edition without a plan): its work waits.
  try {
    await requireAccess(owner);
  } catch (e) {
    if (e instanceof HttpError && e.status === 402) return false;
    throw e;
  }
  if (owner === account) return true;
  return (await q("select 1 from account_links where owner_email = $1 and account_email = $2", [owner, account])).length > 0;
}

// The inbox this request is for: the header's account if it belongs to the signed-in owner.
export async function activeAccount(): Promise<string> {
  return accountFor((await headers()).get("x-sm-account"));
}

// Same check for an inbox named some other way (a download link's ?account=, which a plain link or
// <img> has to use because it cannot send the header).
export async function accountFor(asked: string | null | undefined): Promise<string> {
  const owner = await requireEmail();
  const a = (asked || "").trim().toLowerCase();
  const linked = a && a !== owner ? (await q("select 1 from account_links where owner_email = $1 and account_email = $2", [owner, a])).length > 0 : false;
  const picked = pickAccount(owner, a, () => linked);
  if (!picked) throw new HttpError(403, `${a} is not linked to ${owner}`);
  return picked;
}
