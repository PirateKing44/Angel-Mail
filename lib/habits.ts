// How the owner actually uses email (docs/INBOX-AGENTS-PLAN.md, Phase 1). Two sources, no AI:
// the mailbox study reads the last N days once and counts, per person, what came in, what was
// opened, answered (and how fast), left unread, chased; the action log records what happens from
// then on, in Sterling Mail, by an agent, or anywhere else (Gmail's history). Pure: the counting,
// the history mapping, the page's groups and the SQL. lib/learning.ts runs them.

// One conversation as the study reads it (Gmail metadata only: no bodies).
export type StudyMessage = {
  date: number;
  fromMe: boolean;
  from: string; // email, lower case
  fromName: string;
  to: string[]; // emails, lower case (To and Cc)
  unread: boolean;
  listId: string;
  unsubscribable: boolean;
};
export type StudyThread = { id: string; inInbox: boolean; starred: boolean; labelled: boolean; messages: StudyMessage[] };
export type StudyPage = { threads: StudyThread[]; next?: string };

// What one person adds up to. `replyMs`: how long the owner took to answer them, newest last.
export type Facts = {
  email: string;
  name: string;
  domain: string;
  listId: string;
  threads: number; // conversations with a message from them
  received: number; // their messages
  opened: number; // of those, read
  repliedThreads: number; // conversations where the owner answered them
  archivedUnread: number; // conversations out of the Inbox with their last message never opened
  starredThreads: number;
  labelledThreads: number;
  sentTo: number; // the owner's messages to them
  nudges: number; // the owner writing to them again with no answer in between
  unanswered: number; // conversations where the owner wrote last, over UNANSWERED_MS ago
  replyMs: number[];
  unsubscribable: boolean;
  lastAt: number;
};

export const STUDY_DAYS = 90;
export const UNANSWERED_MS = 3 * 86400_000;
export const MAX_REPLY_SAMPLES = 50;

const blank = (email: string): Facts => ({
  email,
  name: "",
  domain: email.split("@")[1] || "",
  listId: "",
  threads: 0,
  received: 0,
  opened: 0,
  repliedThreads: 0,
  archivedUnread: 0,
  starredThreads: 0,
  labelledThreads: 0,
  sentTo: 0,
  nudges: 0,
  unanswered: 0,
  replyMs: [],
  unsubscribable: false,
  lastAt: 0,
});

// One conversation's facts, per person. `me`: the owner's addresses (every linked inbox), which are
// never counted as someone else.
export function threadFacts(t: StudyThread, me: Set<string>, now: number): Map<string, Facts> {
  const out = new Map<string, Facts>();
  const get = (email: string) => {
    let f = out.get(email);
    if (!f) out.set(email, (f = blank(email)));
    return f;
  };
  const msgs = [...t.messages].sort((a, b) => a.date - b.date);
  const mine = (m: StudyMessage) => m.fromMe || me.has(m.from);
  const theirs = new Set<string>();
  const lastFrom = new Map<string, StudyMessage>();
  const answered = new Set<string>();
  let pending: StudyMessage | null = null; // the latest message from someone else since the owner last wrote
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!mine(m)) {
      if (!m.from) continue;
      const f = get(m.from);
      f.received++;
      if (!m.unread) f.opened++;
      if (m.fromName) f.name = m.fromName;
      if (m.listId) f.listId = m.listId;
      if (m.unsubscribable) f.unsubscribable = true;
      f.lastAt = Math.max(f.lastAt, m.date);
      theirs.add(m.from);
      lastFrom.set(m.from, m);
      pending = m;
      continue;
    }
    const to = [...new Set(m.to)].filter((e) => e && !me.has(e));
    for (const e of to) get(e).sentTo++;
    if (pending) {
      const f = get(pending.from);
      f.replyMs.push(Math.max(0, m.date - pending.date));
      answered.add(pending.from);
      pending = null;
    } else if (i > 0 && mine(msgs[i - 1])) {
      for (const e of to) get(e).nudges++;
    }
  }
  for (const e of theirs) {
    const f = get(e);
    f.threads++;
    if (answered.has(e)) f.repliedThreads++;
    if (!t.inInbox && lastFrom.get(e)?.unread) f.archivedUnread++;
    if (t.starred) f.starredThreads++;
    if (t.labelled) f.labelledThreads++;
  }
  const last = msgs[msgs.length - 1];
  if (last && mine(last) && now - last.date > UNANSWERED_MS) {
    for (const e of new Set(last.to)) if (e && !me.has(e)) get(e).unanswered++;
  }
  return out;
}

export function addFacts(into: Map<string, Facts>, more: Map<string, Facts>): Map<string, Facts> {
  for (const [email, f] of more) {
    const a = into.get(email);
    if (!a) {
      into.set(email, { ...f, replyMs: [...f.replyMs] });
      continue;
    }
    a.name = f.name || a.name;
    a.listId = f.listId || a.listId;
    for (const k of ["threads", "received", "opened", "repliedThreads", "archivedUnread", "starredThreads", "labelledThreads", "sentTo", "nudges", "unanswered"] as const) a[k] += f[k];
    a.replyMs = [...a.replyMs, ...f.replyMs].slice(-MAX_REPLY_SAMPLES);
    a.unsubscribable ||= f.unsubscribable;
    a.lastAt = Math.max(a.lastAt, f.lastAt);
  }
  return into;
}

// A page of the study, added up.
export function pageFacts(threads: StudyThread[], me: Set<string>, now: number): Facts[] {
  const all = new Map<string, Facts>();
  for (const t of threads) addFacts(all, threadFacts(t, me, now));
  return [...all.values()];
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// The "How you use email" page: a few groups, each a short list of people.
export type HabitPerson = { email: string; name: string; received: number; opened: number; replied: number; threads: number; sentTo: number; medianReplyMs: number | null; listId: string; unsubscribable: boolean; chased: number };
export type HabitGroups = {
  totals: { people: number; threads: number; received: number; openedShare: number | null; medianReplyMs: number | null };
  youAnswer: HabitPerson[]; // people you reply to in most of their conversations
  youDontRead: HabitPerson[]; // senders whose mail you hardly ever open
  youChase: HabitPerson[]; // people you follow up with when they go quiet
  youWriteTo: HabitPerson[]; // who you write to most
};

const person = (f: Facts): HabitPerson => ({
  email: f.email,
  name: f.name,
  received: f.received,
  opened: f.opened,
  replied: f.repliedThreads,
  threads: f.threads,
  sentTo: f.sentTo,
  medianReplyMs: median(f.replyMs),
  listId: f.listId,
  unsubscribable: f.unsubscribable,
  chased: f.nudges + f.unanswered,
});

export function habitGroups(rows: Facts[], threadsStudied: number, max = 12): HabitGroups {
  const received = rows.reduce((n, f) => n + f.received, 0);
  const opened = rows.reduce((n, f) => n + f.opened, 0);
  const take = (fs: Facts[], by: (f: Facts) => number) => fs.sort((a, b) => by(b) - by(a) || b.lastAt - a.lastAt).slice(0, max).map(person);
  return {
    totals: {
      people: rows.filter((f) => f.received > 0).length,
      threads: threadsStudied,
      received,
      openedShare: received ? opened / received : null,
      medianReplyMs: median(rows.flatMap((f) => f.replyMs)),
    },
    youAnswer: take(
      rows.filter((f) => f.threads >= 2 && f.repliedThreads / f.threads >= 0.5),
      (f) => f.repliedThreads,
    ),
    youDontRead: take(
      rows.filter((f) => f.received >= 3 && f.opened / f.received <= 0.1 && f.repliedThreads === 0),
      (f) => f.received,
    ),
    youChase: take(
      rows.filter((f) => f.nudges + f.unanswered >= 2),
      (f) => f.nudges + f.unanswered,
    ),
    youWriteTo: take(
      rows.filter((f) => f.sentTo >= 2),
      (f) => f.sentTo,
    ),
  };
}

// Gmail's history (users.history.list) as actions. Gmail says what changed on which message, not
// who did it or when; one action per conversation and kind is kept. A conversation moved to Trash
// or Spam is that, not Done; new Inbox labels are left out (reminders coming back add them too).
type HMessage = { id: string; threadId: string; labelIds?: string[] };
export type HistoryRecord = {
  messagesAdded?: { message: HMessage }[];
  labelsAdded?: { message: HMessage; labelIds?: string[] }[];
  labelsRemoved?: { message: HMessage; labelIds?: string[] }[];
};
export type LoggedAction = "done" | "undone" | "read" | "unread" | "star" | "unstar" | "trash" | "untrash" | "spam" | "unspam" | "unsubscribe" | "resubscribe" | "label" | "remind" | "sent" | "reply_draft";
export type HistoryAction = { threadId: string; action: LoggedAction };

export function historyActions(records: HistoryRecord[]): HistoryAction[] {
  const seen = new Map<string, HistoryAction>();
  const add = (threadId: string, action: LoggedAction) => threadId && seen.set(`${threadId}\u0000${action}`, { threadId, action });
  const binned = new Set<string>();
  for (const r of records) for (const a of r.labelsAdded || []) if (a.labelIds?.some((l) => l === "TRASH" || l === "SPAM")) binned.add(a.message.threadId);
  for (const r of records) {
    for (const m of r.messagesAdded || []) {
      const l = m.message.labelIds || [];
      if (l.includes("SENT") && !l.includes("DRAFT")) add(m.message.threadId, "sent");
    }
    for (const a of r.labelsAdded || []) {
      const t = a.message.threadId;
      for (const l of a.labelIds || []) {
        if (l === "TRASH") add(t, "trash");
        else if (l === "SPAM") add(t, "spam");
        else if (l === "STARRED") add(t, "star");
        else if (l === "UNREAD") add(t, "unread");
        else if (l.startsWith("Label_")) add(t, "label");
      }
    }
    for (const a of r.labelsRemoved || []) {
      const t = a.message.threadId;
      for (const l of a.labelIds || []) {
        if (l === "INBOX" && !binned.has(t)) add(t, "done");
        else if (l === "UNREAD") add(t, "read");
        else if (l === "STARRED") add(t, "unstar");
      }
    }
  }
  return [...seen.values()];
}

// An action Gmail reports may be one Sterling Mail or an agent already logged (Done in the app
// removes INBOX too): these logged actions cover it, so the history copy is skipped.
export const COVERED_BY: Record<string, LoggedAction[]> = {
  done: ["done", "unsubscribe", "spam", "trash", "remind"],
  read: ["read", "unsubscribe"],
  label: ["label", "unsubscribe"],
  star: ["star"],
  unstar: ["unstar"],
  unread: ["unread"],
  trash: ["trash"],
  spam: ["spam"],
  sent: ["sent"],
};

export type ActionSource = "app" | "agent" | "mailbox";

// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const HABITS_SCHEMA = `
create table if not exists mail_actions (
  id text primary key,
  owner_email text not null,
  account_email text not null,
  thread_id text not null,
  action text not null,
  source text not null,
  actor text not null default '',
  sender_email text not null default '',
  at timestamptz not null default now()
);
create index if not exists mail_actions_owner on mail_actions (owner_email, account_email, at);
create index if not exists mail_actions_thread on mail_actions (account_email, thread_id, at);
create table if not exists mail_study (
  owner_email text not null,
  account_email text not null,
  status text not null default 'none',
  days integer not null default 90,
  page_token text,
  threads_seen integer not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  running_at timestamptz,
  error text,
  history_id text,
  synced_at timestamptz,
  primary key (owner_email, account_email)
);
alter table mail_study add column if not exists identity_status text not null default 'pending';
alter table mail_study add column if not exists identity_at timestamptz;
alter table mail_study add column if not exists identity_error text;
alter table mail_study add column if not exists identity_cost double precision not null default 0;
alter table mail_study add column if not exists identity_running_at timestamptz;
create table if not exists sender_habits (
  owner_email text not null,
  account_email text not null,
  email text not null,
  name text not null default '',
  domain text not null default '',
  list_id text not null default '',
  threads integer not null default 0,
  received integer not null default 0,
  opened integer not null default 0,
  replied_threads integer not null default 0,
  archived_unread integer not null default 0,
  starred_threads integer not null default 0,
  labelled_threads integer not null default 0,
  sent_to integer not null default 0,
  nudges integer not null default 0,
  unanswered integer not null default 0,
  reply_ms jsonb not null default '[]',
  unsubscribable boolean not null default false,
  last_at timestamptz,
  primary key (owner_email, account_email, email)
);
create table if not exists mail_profile (
  owner_email text not null,
  account_email text not null,
  profile jsonb not null default '{}',
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (owner_email, account_email)
);
`;

// Saves one key of an inbox's profile (identity, persona, voice) and leaves the others: $1 owner,
// $2 inbox, $3 the key's value as jsonb (lib/stored.ts profileIn, so it is stored encrypted).
export type ProfileKey = "identity" | "persona" | "voice" | "kinds";
export const profileSetSql = (key: ProfileKey) => `insert into mail_profile (owner_email, account_email, profile) values ($1, $2, jsonb_build_object('${key}', $3::jsonb))
     on conflict (owner_email, account_email) do update set profile = mail_profile.profile || jsonb_build_object('${key}', $3::jsonb),
       version = mail_profile.version + 1, updated_at = now()`;

// One action, unless it came from Gmail's history and Sterling Mail or an agent logged one that
// covers it in the last day. $1 id, $2 owner, $3 inbox, $4 thread, $5 action, $6 source, $7 actor,
// $8 sender, $9 the actions that cover it (text[]).
export const LOG_ACTION_SQL = `insert into mail_actions (id, owner_email, account_email, thread_id, action, source, actor, sender_email)
  select $1, $2, $3, $4, $5, $6, $7, $8
  where $6 <> 'mailbox' or not exists (
    select 1 from mail_actions where owner_email = $2 and account_email = $3 and thread_id = $4
      and source <> 'mailbox' and action = any($9::text[]) and at > now() - interval '24 hours')`;

// A page of the study added to what is already counted. $1 owner, $2 inbox, $3 the people (jsonb).
export const ADD_HABITS_SQL = `insert into sender_habits (owner_email, account_email, email, name, domain, list_id, threads, received, opened,
    replied_threads, archived_unread, starred_threads, labelled_threads, sent_to, nudges, unanswered, reply_ms, unsubscribable, last_at)
  select $1, $2, r.email, r.name, r.domain, r.list_id, r.threads, r.received, r.opened, r.replied_threads, r.archived_unread,
    r.starred_threads, r.labelled_threads, r.sent_to, r.nudges, r.unanswered, r.reply_ms, r.unsubscribable,
    case when r.last_at > 0 then to_timestamp(r.last_at / 1000.0) else null end
  from jsonb_to_recordset($3::jsonb) as r(email text, name text, domain text, list_id text, threads integer, received integer,
    opened integer, replied_threads integer, archived_unread integer, starred_threads integer, labelled_threads integer,
    sent_to integer, nudges integer, unanswered integer, reply_ms jsonb, unsubscribable boolean, last_at double precision)
  on conflict (owner_email, account_email, email) do update set
    name = case when excluded.name <> '' then excluded.name else sender_habits.name end,
    list_id = case when excluded.list_id <> '' then excluded.list_id else sender_habits.list_id end,
    threads = sender_habits.threads + excluded.threads,
    received = sender_habits.received + excluded.received,
    opened = sender_habits.opened + excluded.opened,
    replied_threads = sender_habits.replied_threads + excluded.replied_threads,
    archived_unread = sender_habits.archived_unread + excluded.archived_unread,
    starred_threads = sender_habits.starred_threads + excluded.starred_threads,
    labelled_threads = sender_habits.labelled_threads + excluded.labelled_threads,
    sent_to = sender_habits.sent_to + excluded.sent_to,
    nudges = sender_habits.nudges + excluded.nudges,
    unanswered = sender_habits.unanswered + excluded.unanswered,
    reply_ms = (select coalesce(jsonb_agg(v), '[]'::jsonb) from (select v from jsonb_array_elements(sender_habits.reply_ms || excluded.reply_ms) as e(v) limit ${MAX_REPLY_SAMPLES}) s),
    unsubscribable = sender_habits.unsubscribable or excluded.unsubscribable,
    last_at = greatest(sender_habits.last_at, excluded.last_at)`;

export function factsJson(fs: Facts[]): string {
  return JSON.stringify(
    fs.map((f) => ({
      email: f.email,
      name: f.name,
      domain: f.domain,
      list_id: f.listId,
      threads: f.threads,
      received: f.received,
      opened: f.opened,
      replied_threads: f.repliedThreads,
      archived_unread: f.archivedUnread,
      starred_threads: f.starredThreads,
      labelled_threads: f.labelledThreads,
      sent_to: f.sentTo,
      nudges: f.nudges,
      unanswered: f.unanswered,
      reply_ms: f.replyMs,
      unsubscribable: f.unsubscribable,
      last_at: f.lastAt,
    })),
  );
}

// One study step at a time per inbox: the UI's polling, Start and the cron can't run two. A claim
// older than 2 minutes is a step that died. $1 owner, $2 inbox.
export const CLAIM_STUDY_SQL = `update mail_study set running_at = now()
  where owner_email = $1 and account_email = $2 and status = 'running' and (running_at is null or running_at < now() - interval '2 minutes')
  returning *`;

// Gmail's history is read from where the last read stopped; only the read that moves the mark on
// keeps what it found, so two at once can't log the same actions twice. $1 owner, $2 inbox, $3 the
// mark as read, $4 the new one.
export const MOVE_HISTORY_SQL = `update mail_study set history_id = $4, synced_at = now()
  where owner_email = $1 and account_email = $2 and history_id is not distinct from $3
  returning account_email`;

// Until the owner writes their own "about" line (or Phase 2's voice profile does), the inbox's email
// signature stands in: its lines without the name, phone numbers and email addresses, so the model
// still knows the company and role. "" when nothing is left.
export function signatureAbout(text: string, name: string): string {
  const own = name.trim().toLowerCase();
  const lines = text
    .split(/\n+/)
    .map((l) => l.replace(/\s*\(https?:\/\/[^)\s]+\)/g, "").replace(/\s+/g, " ").trim()) // "Site (https://site/)" as written text
    .filter((l) => l && l !== "--" && l.toLowerCase() !== own)
    .filter((l) => !/^[+()\d\s.\-–ext:|]{7,}$/i.test(l) && !/^\S+@\S+\.\S+$/.test(l));
  const s = lines.join(" · ").slice(0, 200);
  return s ? `their email signature reads "${s}"` : "";
}

// Who the agents write as (persona), per inbox. Later phases add the voice profile here.
export type Persona = { name: string; about: string };
export function cleanPersona(p: unknown, fallbackName: string): Persona {
  const o = (p && typeof p === "object" ? p : {}) as { name?: unknown; about?: unknown };
  const name = String(o.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const about = String(o.about ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  return { name: name || fallbackName.trim() || "the owner", about };
}
