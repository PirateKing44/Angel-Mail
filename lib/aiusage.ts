// Monthly AI activity from completed sweeps, skill outcomes and saved or sent drafts.
// Shared by self-host (Settings → AI connections) and the hosted cloud (Settings → Plan and usage).

import type { PanelStat } from "./edition.ts";

export type OutcomeSlice = {
  skill: string;
  runs: number;
  items: number;
  approved: number;
  edited: number;
  dismissed: number;
  calls: number;
  costUsd: number;
};

export type MonthImpact = {
  emailsReviewed: number;
  suggestionsMade: number;
  draftsGenerated: number;
  draftsSaved: number;
  draftsSent: number;
  emailsSorted: number;
  repliesDrafted: number;
  actionsApproved: number;
  totalRuns: number;
  totalCalls: number;
  costUsd: number;
  minutesSaved: number;
  bySkill: OutcomeSlice[];
};

// The durable evidence for the monthly value tiles.  `skill_outcomes` can say a
// model wrote text, but it cannot say whether a browser later saved or sent it.
// The receipt table fills that gap for composer drafts.  Automatic replies use
// their pending-send record.  A server supplies this single account-scoped row
// alongside MONTH_OUTCOMES_SQL.
export type ImpactFacts = {
  emailsReviewed?: number;
  suggestionsMade?: number;
  draftsGenerated?: number;
  draftsSaved?: number;
  draftsSent?: number;
};

// Database columns are snake_case while the summary stays application-shaped.
export function impactFacts(row: Record<string, unknown> | undefined): ImpactFacts {
  const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  return {
    emailsReviewed: n(row?.emails_reviewed),
    suggestionsMade: n(row?.suggestions_made),
    draftsGenerated: n(row?.drafts_generated),
    draftsSaved: n(row?.drafts_saved),
    draftsSent: n(row?.drafts_sent),
  };
}

// Conservative time-saved estimates per AI outcome (minutes):
// - ~25s per email triaged/categorized (reading snippet, deciding archive/unsubscribe/remind)
// - ~3 min per voice-matched reply drafted from context
const MINUTES_PER_SORTED = 0.42;
const MINUTES_PER_DRAFT = 3;

export const MONTH_OUTCOMES_SQL = `
  select skill,
         count(*)::int as runs,
         coalesce(sum(items), 0)::int as items,
         coalesce(sum(approved), 0)::int as approved,
         coalesce(sum(edited), 0)::int as edited,
         coalesce(sum(dismissed), 0)::int as dismissed,
         coalesce(sum(calls), 0)::int as calls,
         coalesce(sum(cost_usd), 0)::double precision as cost_usd
  from skill_outcomes
  where owner_email = $1 and status = 'ok' and created_at >= $2 and created_at < $3
  group by skill
  order by runs desc
`;

// $1 owner, $2 inclusive UTC month start, $3 exclusive UTC month end.
// All clauses are owner-scoped as well as protected by the caller's tenant
// transaction.  Automatic drafts are linked through the proposal item; direct
// composer drafts have their own durable receipt.  A sent direct draft may not
// have a saved_at value when a provider sent it before its first autosave.
export const MONTH_IMPACT_FACTS_SQL = `
  with reviewed as (
    select coalesce(sum(candidates), 0)::int as emails_reviewed,
           coalesce(sum(items), 0)::int as suggestions_made
    from autotriage_runs
    where owner_email = $1 and error is null and started_at >= $2 and started_at < $3
  ), generated as (
    select count(*)::int as drafts_generated
    from skill_outcomes
    where owner_email = $1 and skill = 'draft' and status = 'ok' and created_at >= $2 and created_at < $3
  ), automatic_receipts as (
    select ps.account_email,
           encode(sha256(convert_to('draft:' || ps.gmail_draft_id, 'UTF8')), 'hex') as draft_key,
           ps.created_at as saved_at, case when ps.status = 'sent' then ps.decided_at end as sent_at
    from agent_proposals p
    join agent_proposal_items i on i.proposal_id = p.id and i.action = 'reply'
    join pending_sends ps on ps.id = i.result ->> 'reviewId'
      and ps.owner_email = p.owner_email and ps.account_email = p.account_email
    where p.owner_email = $1 and p.source = 'auto'
      and coalesce(ps.gmail_draft_id, '') <> ''
  ), agent_receipts as (
    select ps.account_email,
           encode(sha256(convert_to('draft:' || ps.gmail_draft_id, 'UTF8')), 'hex') as draft_key,
           ps.created_at as saved_at, case when ps.status = 'sent' then ps.decided_at end as sent_at
    from skill_outcomes s
    join pending_sends ps on ps.id = s.result_id
      and ps.owner_email = s.owner_email and ps.account_email = s.account_email
    where s.owner_email = $1 and s.skill = 'draft' and s.status = 'ok'
      and coalesce(ps.gmail_draft_id, '') <> ''
  ), receipt_events as (
    select account_email, draft_key, saved_at, sent_at from automatic_receipts
    union all
    select account_email, draft_key, saved_at, sent_at from agent_receipts
    union all
    select account_email, draft_key, saved_at, sent_at
    from ai_draft_receipts where owner_email = $1 and draft_key <> ''
  ), receipts as (
    select account_email, draft_key, min(saved_at) as saved_at, min(sent_at) as sent_at
    from receipt_events
    group by account_email, draft_key
  ), composer as (
    select count(*) filter (where saved_at >= $2 and saved_at < $3)::int as drafts_saved,
           count(*) filter (where sent_at >= $2 and sent_at < $3)::int as drafts_sent
    from receipts
  )
  select reviewed.emails_reviewed, reviewed.suggestions_made, generated.drafts_generated,
         composer.drafts_saved, composer.drafts_sent
  from reviewed cross join generated cross join composer
`;

export function monthBounds(now = new Date()): { from: string; to: string; label: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const from = new Date(Date.UTC(y, m, 1)).toISOString();
  const to = new Date(Date.UTC(y, m + 1, 1)).toISOString();
  const label = new Date(Date.UTC(y, m, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { from, to, label };
}

export function summarizeImpact(rows: Array<Record<string, unknown>>, facts: ImpactFacts = {}): MonthImpact {
  const bySkill: OutcomeSlice[] = rows.map((r) => ({
    skill: String(r.skill || ""),
    runs: Number(r.runs || 0),
    items: Number(r.items || 0),
    approved: Number(r.approved || 0),
    edited: Number(r.edited || 0),
    dismissed: Number(r.dismissed || 0),
    calls: Number(r.calls || 0),
    costUsd: Number(r.cost_usd ?? r.costUsd ?? 0),
  }));
  let emailsSorted = 0;
  let repliesDrafted = 0;
  let actionsApproved = 0;
  let totalRuns = 0;
  let totalCalls = 0;
  let costUsd = 0;
  for (const s of bySkill) {
    totalRuns += s.runs;
    totalCalls += s.calls;
    costUsd += s.costUsd;
    actionsApproved += s.approved;
    if (s.skill === "triage" || s.skill === "sort") emailsSorted += s.items;
    if (s.skill === "draft") repliesDrafted += s.runs;
  }
  const emailsReviewed = Math.max(0, Math.floor(Number(facts.emailsReviewed ?? 0)));
  const suggestionsMade = Math.max(0, Math.floor(Number(facts.suggestionsMade ?? emailsSorted)));
  const draftsGenerated = Math.max(0, Math.floor(Number(facts.draftsGenerated ?? repliesDrafted)));
  const draftsSaved = Math.max(0, Math.floor(Number(facts.draftsSaved ?? 0)));
  const draftsSent = Math.max(0, Math.floor(Number(facts.draftsSent ?? 0)));
  const minutesSaved = Math.round(suggestionsMade * MINUTES_PER_SORTED + draftsGenerated * MINUTES_PER_DRAFT);
  return { emailsReviewed, suggestionsMade, draftsGenerated, draftsSaved, draftsSent, emailsSorted, repliesDrafted, actionsApproved, totalRuns, totalCalls, costUsd, minutesSaved, bySkill };
}

export function formatTimeSaved(minutes: number): string {
  if (minutes <= 0) return "0 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (hours < 10) {
    const n = hours.toFixed(1).replace(/\.0$/, "");
    return `~${n} ${n === "1" ? "hr" : "hrs"}`;
  }
  return `~${Math.round(hours)} hrs`;
}

export function meterTone(percent: number): "ok" | "warn" | "full" {
  if (percent >= 95) return "full";
  if (percent >= 75) return "warn";
  return "ok";
}

export function impactStats(impact: MonthImpact): PanelStat[] {
  return [
    {
      label: "Emails reviewed",
      value: impact.emailsReviewed.toLocaleString(),
      note: "Includes repeat reviews",
    },
    {
      label: "Suggestions made",
      value: impact.suggestionsMade.toLocaleString(),
      note: impact.actionsApproved > 0 ? `${impact.actionsApproved.toLocaleString()} approved` : "Ready for your review",
    },
    {
      label: "Drafts generated",
      value: impact.draftsGenerated.toLocaleString(),
      note: "Includes rewrites",
    },
    {
      label: "Drafts saved",
      value: impact.draftsSaved.toLocaleString(),
      note: "Earlier composer saves unavailable",
    },
    {
      label: "Drafts sent",
      value: impact.draftsSent.toLocaleString(),
      note: "Delivered in Angel Mail",
    },
    {
      label: "Est. time saved",
      value: formatTimeSaved(impact.minutesSaved),
      note: "From suggestions and drafts",
    },
  ];
}
