// How many inboxes an account has, and linking one within the edition's limit (lib/edition.ts
// mailboxLimit; the cloud's plans, docs/ROADMAP.md 3.2). Pure: the SQL is run by lib/accounts.ts and
// tested on PGlite (test/edition.test.ts). An account's inboxes are its members' own sign-ins plus every
// other inbox linked to any of them, each counted once.

// $1 the owner, $2 the inbox.
export const LINK_SQL = `insert into account_links (owner_email, account_email, position)
     values ($1, $2, (select coalesce(max(position), 0) + 1 from account_links where owner_email = $1))
     on conflict (owner_email, account_email) do nothing`;

// The inboxes of account $1.
export const MAILBOXES_OF = (acct: string) => `(select count(*) from (
       select owner_email as inbox from account_members where account_id = ${acct}
       union select account_email from account_links where account_id = ${acct}
     ) boxes)`;

export const MAILBOX_COUNT_SQL = `select ${MAILBOXES_OF("$1")}::int as n`;

// One conditional insert: $1 the owner, $2 the inbox, $3 the limit (inboxes in all), $4 the
// account. Returns a row when the inbox is linked now or already was; nothing when the account is full.
// An inbox the account already has (linked by another member, or a member's own) doesn't count again.
// Two links finishing in the same instant could both see the last place free (the count isn't a lock);
// a link is a person going through Google's consent screen, not a loop that could run up a bill.
export const LINK_WITHIN_SQL = `with fits as (
    select 1 where exists (select 1 from account_links where account_id = $4 and account_email = $2)
       or exists (select 1 from account_members where account_id = $4 and owner_email = $2)
       or ${MAILBOXES_OF("$4")} < $3::int
  ), made as (
    insert into account_links (owner_email, account_email, position, account_id)
    select $1, $2, (select coalesce(max(position), 0) + 1 from account_links where owner_email = $1), $4 from fits
    on conflict (owner_email, account_email) do nothing
    returning 1
  )
  select 1 from made
  union all select 1 from account_links where owner_email = $1 and account_email = $2
  limit 1`;

// A refused link: the tokens kept for the inbox go again unless the account uses it otherwise.
// $1 the inbox, $2 the account, $3 true when the member whose own inbox it is was removed.
export const UNLINKED_TOKENS_SQL = `delete from google_accounts where email = $1 and account_id = $2
  and not exists (select 1 from account_links where account_email = $1 and account_id = $2)
  and ($3::boolean or not exists (select 1 from account_members where owner_email = $1))`;

// Removing an inbox from an owner ends everything that reads or works it without them there (C13): its
// automatic triage, the mailbox study and what it counted, similar-reply vectors, waiting AI jobs,
// reminders, scheduled sends and retention rules. Each statement takes $1 the owner, $2 the inbox; the
// link goes first, so anything already running fails its own ownership check. What the owner wrote
// (signature, voice, sent tracking) stays, in case the inbox comes back.
export const UNLINK_SQL = [
  "delete from account_links where owner_email = $1 and account_email = $2",
  "delete from autotriage_settings where owner_email = $1 and account_email = $2",
  "delete from mail_study where owner_email = $1 and account_email = $2",
  "delete from sender_habits where owner_email = $1 and account_email = $2",
  "delete from sent_vectors where owner_email = $1 and account_email = $2",
  "delete from ai_jobs where owner_email = $1 and account_email = $2 and status in ('waiting', 'running', 'finishing')",
  "update reminders set status = 'cancelled', detail = 'The inbox was removed', updated_at = now() where owner_email = $1 and account_email = $2 and status in ('pending', 'firing')",
  "update retention_rules set enabled = false where owner_email = $1 and account_email = $2",
  "update pending_sends set status = 'pending', decided_at = null, approved_via = null, result = null where owner_email = $1 and account_email = $2 and status = 'scheduled'",
  "update scheduled_sends set status = 'cancelled', updated_at = now() where owner_email = $1 and account_email = $2 and status in ('waiting', 'failed')",
];

// The tracked sends of these threads ($1) from these inboxes ($2): lib/store.ts readStatusByMessage (C17).
export const TRACKED_SQL = `select id, gmail_message_id, gmail_thread_id, recipients, sent_at from tracked_messages
  where gmail_thread_id = any($1::text[]) and (account_email = any($2::text[]) or coalesce(account_email, '') = '') order by sent_at`;

// A removed user's tokens (lib/tokens.ts expireRemoved). $1 their addresses. Deleting a connection takes
// its access and refresh tokens along (oauth_tokens cascades).
// They are refused from the first moment; the rows go once they have been out for REMOVED_DAYS, so a
// server started with the wrong settings for an afternoon loses nobody's connections (migration 12).
export const REMOVED_DAYS = 3;
export const OUT_TOKENS_SQL = "update api_tokens set refused_at = now() where owner_email = any($1::text[]) and refused_at is null";
export const BACK_TOKENS_SQL = "update api_tokens set refused_at = null where owner_email <> all($1::text[]) and refused_at is not null";
export const EXPIRE_TOKENS_SQL = `delete from api_tokens where owner_email = any($1::text[]) and refused_at < now() - interval '${REMOVED_DAYS} days' returning id`;
export const EXPIRE_CODES_SQL = "delete from oauth_codes where owner_email = any($1::text[])";

export const mailboxLimitMessage = (limit: number) =>
  `Your plan has room for ${limit} ${limit === 1 ? "inbox" : "inboxes"}, and they are all in use. Remove one, or choose a bigger plan in Settings.`;
