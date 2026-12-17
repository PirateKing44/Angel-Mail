// Deleting mail forever (roadmap CL.1, CL.2): Shred, Delete forever in Trash and Spam, Free up space
// and retention rules. Gmail's Trash keeps a conversation for 30 days, readable by anyone who gets into
// the account and counted against the owner's storage; these skip it. Pure and shared with the client:
// what each cleanup group and rule looks for, how that becomes a Gmail search, the checks every
// deletion passes, the words the app says, and the retention rules' table and SQL. lib/forever-server.ts
// runs them.
//
// Who may delete forever: the owner, in their own session, after confirming. Never an agent, a worker
// or an MCP tool (lib/propose.ts has no such action; ThreadAction has none), and never from search text
// typed in a request: a deletion is a cleanup group's id, a rule's three fields, or conversation ids,
// and this file alone turns those into a search. Starred mail is always left alone outside Trash and
// Spam, so are drafts; rules leave the owner's own sent mail alone too.

import { tenantSql } from "./tenancy.ts";

export const CATEGORIES = ["promotions", "social", "updates", "forums"] as const;
export type Category = (typeof CATEGORIES)[number];

// What a deletion looks for. Only these fields, each checked by filterProblem().
export type MailFilter = {
  in?: "trash" | "spam"; // unset: everywhere except Trash and Spam
  from?: string; // an address or a whole domain
  label?: string; // one of the owner's own labels, by name
  category?: Category;
  codes?: boolean; // sign-in and verification codes (CODE_PHRASES in the subject)
  largerMb?: number;
  olderThanDays?: number;
  hasAttachment?: boolean;
  keepOwn?: boolean; // leave the owner's own sent mail (rules)
};

// Subjects that carry a one-time code. Phrases, not single words, so "code review" stays.
export const CODE_PHRASES = [
  "verification code",
  "security code",
  "sign-in code",
  "sign in code",
  "login code",
  "log-in code",
  "one-time code",
  "one-time password",
  "one-time passcode",
  "confirmation code",
  "authentication code",
  "your code is",
  "two-step verification",
  "2-step verification",
] as const;
const CODE_RE = new RegExp(CODE_PHRASES.map((p) => p.replace(/[-]/g, "[- ]?")).join("|"), "i");
export const isCodeSubject = (subject: string) => CODE_RE.test(subject);

const ADDRESS = /^[a-z0-9._%+'-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
const DOMAIN = /^(?=.{4,200}$)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
const LABEL = /^[^"()\\\r\n\t{}]{1,100}$/;
// Gmail's system labels can't be a rule's label: Inbox, Sent and the rest have their own meaning.
const SYSTEM_LABELS = new Set(["inbox", "sent", "draft", "drafts", "spam", "trash", "starred", "important", "unread", "chat", "chats", "all", "all mail", "scheduled", "snoozed"]);

export const MAX_DAYS = 3650;
export const MAX_MB = 50;

// The sender a rule names: a whole address, or a domain ("@news.example" or "news.example").
export function cleanSender(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase().replace(/^@/, "");
  if (ADDRESS.test(s) || DOMAIN.test(s)) return s;
  return null;
}

export function cleanLabelName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\s+/g, " ");
  if (!LABEL.test(s) || SYSTEM_LABELS.has(s.toLowerCase())) return null;
  return s;
}

const whole = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;

// Why a filter must not run, or null. Outside Trash and Spam a deletion must narrow by something
// besides age: "everything older than a year" is never a deletion this app makes.
export function filterProblem(f: MailFilter): string | null {
  if (f.in !== undefined && f.in !== "trash" && f.in !== "spam") return "Only Trash and Spam can be emptied.";
  if (f.from !== undefined && cleanSender(f.from) !== f.from) return "The sender should be an address or a domain.";
  if (f.label !== undefined && cleanLabelName(f.label) !== f.label) return "That label can't be used.";
  if (f.category !== undefined && !CATEGORIES.includes(f.category)) return "Unknown category.";
  if (f.largerMb !== undefined && !whole(f.largerMb, 1, MAX_MB)) return `Size should be 1 to ${MAX_MB} MB.`;
  if (f.olderThanDays !== undefined && !whole(f.olderThanDays, 1, MAX_DAYS)) return `Age should be 1 to ${MAX_DAYS} days.`;
  if (f.codes !== undefined && f.codes !== true) return "Bad filter.";
  if (f.hasAttachment !== undefined && f.hasAttachment !== true) return "Bad filter.";
  if (!f.in && !f.from && !f.label && !f.category && !f.codes && !f.largerMb) return "A deletion outside Trash and Spam needs a sender, label, category, codes or size.";
  return null;
}

const labelTerm = (name: string) => `label:${name.toLowerCase().replace(/[\s/&]+/g, "-")}`;

// The Gmail search for a filter (users.messages.list / users.threads.list `q`), and whether Trash and
// Spam must be included. Throws on a filter that fails filterProblem().
export function filterQuery(f: MailFilter): { q: string; includeSpamTrash: boolean } {
  const problem = filterProblem(f);
  if (problem) throw new Error(problem);
  const parts: string[] = [];
  if (f.in) parts.push(`in:${f.in}`);
  if (f.from) parts.push(`from:(${f.from})`);
  if (f.label) parts.push(labelTerm(f.label));
  if (f.category) parts.push(`category:${f.category}`);
  if (f.codes) parts.push(`subject:(${CODE_PHRASES.map((p) => `"${p}"`).join(" OR ")})`);
  if (f.hasAttachment) parts.push("has:attachment");
  if (f.largerMb) parts.push(`larger:${f.largerMb}M`);
  if (f.olderThanDays) parts.push(`older_than:${f.olderThanDays}d`);
  if (!f.in) parts.push("-is:starred", "-in:drafts", "-in:chats");
  if (f.keepOwn) parts.push("-from:me");
  return { q: parts.join(" "), includeSpamTrash: !!f.in };
}

// The same test on one message, for the demo mailbox (lib/demo.ts), which has no search engine.
export type FilterMsg = { from: string; subject: string; date: number; labels: Iterable<string>; bytes: number; hasAttachment: boolean; fromMe: boolean };
export function matchesFilter(m: FilterMsg, f: MailFilter, now = Date.now()): boolean {
  if (filterProblem(f)) return false;
  const labels = new Set(m.labels);
  const trashed = labels.has("TRASH");
  const spam = labels.has("SPAM");
  if (f.in === "trash" ? !trashed : f.in === "spam" ? !spam : trashed || spam) return false;
  if (!f.in && (labels.has("STARRED") || labels.has("DRAFT"))) return false;
  if (f.keepOwn && m.fromMe) return false;
  if (f.from) {
    const from = m.from.toLowerCase();
    if (f.from.includes("@") ? from !== f.from : !(from.endsWith(`@${f.from}`) || from.endsWith(`.${f.from}`))) return false;
  }
  if (f.label && !labels.has(`L:${f.label}`)) return false;
  if (f.category && !labels.has(`CATEGORY_${f.category.toUpperCase()}`)) return false;
  if (f.codes && !isCodeSubject(m.subject)) return false;
  if (f.hasAttachment && !m.hasAttachment) return false;
  if (f.largerMb && m.bytes <= f.largerMb * 1024 * 1024) return false;
  if (f.olderThanDays && m.date > now - f.olderThanDays * 86_400_000) return false;
  return true;
}

// ---- Free up space: the groups the cleanup page offers ----

export type CleanupGroupId = "trash" | "spam" | "large" | "files" | "promotions" | "codes";
export type CleanupGroup = { id: CleanupGroupId; title: string; note: string; filter: MailFilter; empty?: boolean };

export const CLEANUP_GROUPS: readonly CleanupGroup[] = [
  { id: "trash", title: "Trash", note: "Mail you deleted. Gmail keeps it 30 days, and it counts against your storage until then.", filter: { in: "trash" }, empty: true },
  { id: "spam", title: "Spam", note: "Gmail deletes spam after 30 days. Until then it takes up space.", filter: { in: "spam" }, empty: true },
  { id: "large", title: "Big emails", note: "Emails over 10 MB, the biggest first. Starred ones are left alone.", filter: { largerMb: 10 } },
  { id: "files", title: "Old files", note: "Emails with files, over 2 MB and more than two years old.", filter: { hasAttachment: true, largerMb: 2, olderThanDays: 730 } },
  { id: "promotions", title: "Old promotions", note: "Gmail's Promotions tab, older than a year.", filter: { category: "promotions", olderThanDays: 365 } },
  { id: "codes", title: "Old sign-in codes", note: "Verification and sign-in codes older than a week. Anyone who gets into your account can read them.", filter: { codes: true, olderThanDays: 7 } },
];
export const groupNamed = (id: unknown): CleanupGroup | undefined => CLEANUP_GROUPS.find((g) => g.id === id);

// One conversation as the cleanup page lists it: who, what, when and how big. Sizes are Gmail's own
// estimate (sizeEstimate), summed over the conversation's messages.
export type CleanupRow = { id: string; subject: string; from: string; date: number; bytes: number; messages: number; hasAttachment: boolean };
export type CleanupScan = { group: CleanupGroupId | "rule"; rows: CleanupRow[]; count: number; bytes: number; more: boolean };

// How many conversations one look reads (each costs a Gmail request), and how many a delete takes.
export const SCAN_MAX = 50;
export const DELETE_MAX = 100;
// A bulk delete (Empty Trash, a whole group, a rule) works in slices this big, within a time budget.
export const SLICE_MESSAGES = 1000;

// ---- The words ----

// What the owner types to confirm a bulk deletion (Empty Trash, a whole group, a rule's Run now).
export const CONFIRM_WORD = "delete";
export const confirmed = (typed: unknown) => typeof typed === "string" && typed.trim().toLowerCase() === CONFIRM_WORD;

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 KB";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// How a deletion came about (the audit log's `how`).
export const HOWS = ["shred", "delete", "empty", "cleanup", "rule"] as const;
export type How = (typeof HOWS)[number];

// The toast after a deletion. Shred and Delete forever name the conversation count; bulk ones the messages.
export function deletedText(how: How, n: number): string {
  if (how === "shred") return n === 1 ? "Shredded. It's gone from Gmail for good." : `Shredded ${plural(n, "conversation")}.`;
  if (how === "delete") return `Deleted ${plural(n, "conversation")} forever.`;
  return `Deleted ${plural(n, "email")} forever.`;
}

// What the confirmation says before Shred or Delete forever. One place, so the web and the phone
// layout say the same thing.
export function shredWarning(n: number, inTrash: boolean): { title: string; body: string; button: string } {
  const what = n === 1 ? "this conversation" : `these ${n} conversations`;
  if (inTrash)
    return {
      title: n === 1 ? "Delete forever?" : `Delete ${n} conversations forever?`,
      body: `Gmail deletes ${what} right away instead of in 30 days. Nobody can bring ${n === 1 ? "it" : "them"} back.`,
      button: "Delete forever",
    };
  return {
    title: n === 1 ? "Shred this conversation?" : `Shred ${n} conversations?`,
    body: `${n === 1 ? "It skips" : "They skip"} Trash and ${n === 1 ? "is" : "are"} deleted from Gmail for good, with every email and file in ${n === 1 ? "it" : "them"}. Nobody can bring ${n === 1 ? "it" : "them"} back. Use it for mail you don't want anyone to find: codes, statements, ID numbers.`,
    button: "Shred",
  };
}

// The wait before a shred goes to Gmail, so Undo (Z) can stop it. Nothing is deleted until it ends;
// leaving the page during it deletes nothing.
export const SHRED_HOLD_MS = 5000;

// ---- Retention rules (CL.2) ----

export const RULE_KINDS = ["sender", "label", "category", "codes"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_DAYS = [1, 7, 30, 90, 180, 365, 730, 1825] as const;
export const MAX_RULES = 50;
// A rule deletes at most this many emails a day; a bigger backlog is cleared over the following days.
export const RULE_DAILY_MAX = 2000;

export type RuleInput = { kind: RuleKind; value: string; days: number };
export type RetentionRule = RuleInput & {
  id: string;
  inbox: string;
  enabled: boolean;
  createdAt: number;
  nextRunAt: number;
  lastRunAt: number | null;
  lastDeleted: number;
  totalDeleted: number;
  lastError: string | null;
};

// A rule as the owner sent it, or the reason it can't be saved.
export function cleanRule(raw: unknown): RuleInput | string {
  if (!raw || typeof raw !== "object") return "Bad rule.";
  const r = raw as Record<string, unknown>;
  const kind = r.kind as RuleKind;
  if (!RULE_KINDS.includes(kind)) return "Pick what the rule looks for.";
  const days = r.days;
  if (!whole(days, 1, MAX_DAYS)) return `Pick how old, 1 to ${MAX_DAYS} days.`;
  let value = "";
  if (kind === "sender") {
    const s = cleanSender(r.value);
    if (!s) return "Type an address (news@shop.example) or a domain (shop.example).";
    value = s;
  } else if (kind === "label") {
    const l = cleanLabelName(r.value);
    if (!l) return "Pick one of your labels.";
    value = l;
  } else if (kind === "category") {
    if (!CATEGORIES.includes(r.value as Category)) return "Pick a category.";
    value = r.value as string;
  }
  return { kind, value, days: days as number };
}

export function ruleFilter(r: RuleInput): MailFilter {
  const base: MailFilter = { olderThanDays: r.days, keepOwn: true };
  if (r.kind === "sender") return { ...base, from: r.value };
  if (r.kind === "label") return { ...base, label: r.value };
  if (r.kind === "category") return { ...base, category: r.value as Category };
  return { ...base, codes: true };
}

export function daysText(d: number): string {
  if (d % 365 === 0) return d === 365 ? "a year" : `${d / 365} years`;
  if (d === 1) return "a day";
  if (d === 7) return "a week";
  if (d % 30 === 0 && d < 365) return d === 30 ? "a month" : `${d / 30} months`;
  return `${d} days`;
}

const CATEGORY_WORDS: Record<Category, string> = { promotions: "Promotions", social: "Social", updates: "Updates", forums: "Forums" };
export const categoryWord = (c: string) => CATEGORY_WORDS[c as Category] || c;

// "Mail from news@shop.example, once it's 3 months old"
export function ruleText(r: RuleInput): string {
  const what =
    r.kind === "sender" ? `Mail from ${r.value.includes("@") ? r.value : `anyone at ${r.value}`}` : r.kind === "label" ? `Mail labelled ${r.value}` : r.kind === "category" ? `${categoryWord(r.value)} mail` : "Sign-in and verification codes";
  return `${what}, once it's ${daysText(r.days)} old`;
}

export const RETENTION_SCHEMA = `
create table if not exists retention_rules (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  kind text not null,
  value text not null default '',
  days integer not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  next_run_at timestamptz not null default now() + interval '20 hours',
  last_run_at timestamptz,
  last_deleted integer not null default 0,
  total_deleted bigint not null default 0,
  last_error text
);
create unique index if not exists retention_rules_one on retention_rules (owner_email, account_email, kind, value);
create index if not exists retention_rules_due on retention_rules (enabled, next_run_at);
${tenantSql("retention_rules")}`;

// A rule saved (new, or the same sender/label/category again with other days). Every save waits 20
// hours before its first run, so a rule saved by mistake can be changed or removed first; Run now is
// the way to start sooner. $1 id, $2 owner, $3 inbox, $4 kind, $5 value, $6 days, $7 enabled.
export const SAVE_RULE_SQL = `insert into retention_rules (id, owner_email, account_email, kind, value, days, enabled)
values ($1, $2, $3, $4, $5, $6, $7)
on conflict (owner_email, account_email, kind, value) do update set days = excluded.days, enabled = excluded.enabled,
  updated_at = now(), next_run_at = now() + interval '20 hours', last_error = null
returning *`;

// Switching a rule on starts its wait again; off just stops it. $1 id, $2 owner, $3 on.
export const SWITCH_RULE_SQL = `update retention_rules set enabled = $3, updated_at = now(),
  next_run_at = case when $3 and not enabled then now() + interval '20 hours' else next_run_at end
where id = $1 and owner_email = $2 returning *`;

export const LIST_RULES_SQL = "select * from retention_rules where owner_email = $1 and account_email = $2 order by created_at";
export const COUNT_RULES_SQL = "select count(*)::int as n from retention_rules where owner_email = $1";
export const REMOVE_RULE_SQL = "delete from retention_rules where id = $1 and owner_email = $2 returning *";

// The daily claim (N8): every rule that is on and due, at most $1, moved on 20 hours in one
// conditional update, so two runners never run the same rule the same day.
export const CLAIM_DUE_RULES_SQL = `update retention_rules r set next_run_at = now() + interval '20 hours', last_run_at = now(), updated_at = now()
where r.id in (
  select id from retention_rules where enabled and next_run_at <= now() order by next_run_at limit $1 for update skip locked
) and r.enabled and r.next_run_at <= now()
returning *`;

// Run now: one rule of this owner, at most once a minute (a double click runs it once).
// $1 id, $2 owner.
export const CLAIM_RULE_SQL = `update retention_rules set next_run_at = now() + interval '20 hours', last_run_at = now(), updated_at = now()
where id = $1 and owner_email = $2 and enabled and (last_run_at is null or last_run_at < now() - interval '1 minute')
returning *`;

// $1 id, $2 deleted, $3 error or null.
export const FINISH_RULE_SQL = `update retention_rules set last_deleted = $2::integer, total_deleted = total_deleted + $2::integer, last_error = $3, updated_at = now() where id = $1`;

type RuleRow = {
  id: string;
  account_email: string;
  kind: string;
  value: string;
  days: number;
  enabled: boolean;
  created_at: string | Date;
  next_run_at: string | Date;
  last_run_at: string | Date | null;
  last_deleted: number;
  total_deleted: number | string;
  last_error: string | null;
};
const ms = (v: string | Date | null) => (v === null ? null : new Date(v).getTime());
export function toRule(row: RuleRow): RetentionRule {
  return {
    id: row.id,
    inbox: row.account_email,
    kind: row.kind as RuleKind,
    value: row.value,
    days: row.days,
    enabled: row.enabled,
    createdAt: ms(row.created_at)!,
    nextRunAt: ms(row.next_run_at)!,
    lastRunAt: ms(row.last_run_at),
    lastDeleted: row.last_deleted,
    totalDeleted: Number(row.total_deleted),
    lastError: row.last_error,
  };
}

// ---- Shred also forgets what Angel Mail kept about the conversation ----

// Our own rows about a shredded conversation, by inbox ($1) and Gmail thread ids ($2 text[]), for one
// owner ($3): its reminders, unsubscribe requests and logged actions go; the conversation copy in an
// agent proposal is blanked; tracked sends in it (subject, recipients, opens) go. The sent-reply index
// (sent_vectors) is keyed by message id: $4 text[] are the shredded messages.
export const FORGET_SQL = [
  "delete from reminders where owner_email = $3 and account_email = $1 and thread_id = any($2::text[]) and $4::text[] is not null",
  "delete from unsubscribes where owner_email = $3 and account_email = $1 and thread_id = any($2::text[]) and $4::text[] is not null",
  "delete from mail_actions where owner_email = $3 and account_email = $1 and thread_id = any($2::text[]) and $4::text[] is not null",
  `update agent_proposal_items set thread = '{}'::jsonb where thread_id = any($2::text[])
     and proposal_id in (select id from agent_proposals where owner_email = $3 and account_email = $1) and $4::text[] is not null`,
  "delete from tracked_messages where account_email = $1 and gmail_thread_id = any($2::text[]) and $3::text is not null and $4::text[] is not null",
  "delete from sent_vectors where owner_email = $3 and account_email = $1 and message_id = any($4::text[]) and $2::text[] is not null",
] as const;
