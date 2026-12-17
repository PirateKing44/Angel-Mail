// Content-free composer events. The provider's stable draft ID identifies a draft
// across autosaves and reopening it. A direct send can precede the first save.
import { createHash } from "node:crypto";
import { tenantSql } from "./tenancy.ts";

export const DRAFT_RECEIPT_SCHEMA = `
create table if not exists ai_draft_receipts (
  owner_email text not null,
  account_email text not null,
  draft_key text not null,
  run_id text not null,
  saved_at timestamptz,
  sent_at timestamptz,
  check (saved_at is not null or sent_at is not null),
  primary key (owner_email, account_email, draft_key),
  unique (owner_email, account_email, run_id)
);
${tenantSql("ai_draft_receipts")}
`;

// Only a successful generation in this inbox can create a receipt. Use its tenant
// even when a scheduled send runs under system scope. Preserve the first event
// timestamps across retries, autosaves and new suggestions for the same draft.
export const RECORD_DRAFT_SQL = `insert into ai_draft_receipts as d
    (account_id, owner_email, account_email, draft_key, run_id, saved_at, sent_at)
  select s.account_id, s.owner_email, s.account_email, $4, s.id,
         case when not $5::boolean then now() end, case when $5::boolean then now() end
  from skill_outcomes s
  where s.owner_email = $1 and s.account_email = $2 and s.id = $3
    and s.skill = 'draft' and s.status = 'ok'
  on conflict (owner_email, account_email, draft_key) do update set
    saved_at = coalesce(d.saved_at, excluded.saved_at),
    sent_at = coalesce(d.sent_at, excluded.sent_at)
  where d.account_id = excluded.account_id`;

// A reopened draft has a provider ID but may no longer have an AI run ID.
// A manual draft has no matching row, so sending it doesn't add to the count.
export const SEND_SAVED_DRAFT_SQL = `update ai_draft_receipts set sent_at = now()
  where owner_email = $1 and account_email = $2 and draft_key = $3 and sent_at is null`;

export function draftEvent(owner: string, account: string, runId: string | undefined, draftId: string | undefined, sent: boolean) {
  if (!owner || !account || (!draftId && (!sent || !runId))) return null;
  const key = createHash("sha256").update(draftId ? "draft:" + draftId : "run:" + runId).digest("hex");
  if (!runId) return sent ? { sql: SEND_SAVED_DRAFT_SQL, params: [owner, account, key] } : null;
  return { sql: RECORD_DRAFT_SQL, params: [owner, account, runId, key, sent] };
}
