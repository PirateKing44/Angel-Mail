import "server-only";
import { profileIn, profileOut } from "./stored.ts";
import { profileChoice, providerStates } from "./aikeys.ts";
import { resolveProfile } from "./ai.ts";
import { planSkill, runSkill } from "./skillrun.ts";
import { linkRun, serverHost } from "./skillhost.ts";
import { profileSkill, type ProfileInput } from "./skills/profile.ts";
import { randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { withAccount } from "./scope.ts";
import { HttpError, isDemo } from "./auth.ts";
import { ownWordsOnly } from "./errors.ts";
import { listAccounts, stillOwns } from "./accounts.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { htmlToText } from "./mime.ts";
import {
  CLAIM_IDENTITY_SQL,
  MAX_MATERIAL,
  OTHER_SAMPLES,
  SENT_SAMPLES,
  cleanIdentity,
  identityContext,
  identityMaterial,
  type StoredIdentity,
} from "./identity.ts";
import {
  ADD_HABITS_SQL,
  CLAIM_STUDY_SQL,
  COVERED_BY,
  LOG_ACTION_SQL,
  MOVE_HISTORY_SQL,
  STUDY_DAYS,
  cleanPersona,
  factsJson,
  signatureAbout,
  habitGroups,
  historyActions,
  pageFacts,
  profileSetSql,
  type ActionSource,
  type Facts,
  type HabitGroups,
  type LoggedAction,
  type Persona,
} from "./habits.ts";
import { log } from "./log.ts";

// Learning how the owner uses email (lib/habits.ts, docs/INBOX-AGENTS-PLAN.md Phase 1): the action
// log, the mailbox study (a few pages per step, so a function never runs long; the page and the cron
// keep it going), Gmail history sync for what happens outside Sterling Mail, and the persona the
// agents write as. Nothing here uses AI or changes mail.

const id = () => randomBytes(8).toString("base64url");

// The owner's own addresses: never counted as someone else.
async function myAddresses(owner: string): Promise<Set<string>> {
  if (isDemo()) return new Set([owner]);
  return new Set((await listAccounts(owner)).map((a) => a.email.toLowerCase()));
}

// The other person in each conversation (the first participant who isn't the inbox), for the log.
async function sendersOf(box: MailProvider, threadIds: string[]): Promise<Map<string, string>> {
  const rows = await box.summaries(threadIds.slice(0, 100)).catch(() => []);
  return new Map(rows.map((t) => [t.id, (t.participants.find((p) => p.name !== "me")?.email || "").toLowerCase()]));
}

// Logs actions on conversations. Never throws: the log must not break the action it records.
export async function logActions(
  owner: string,
  box: MailProvider,
  threadIds: string[],
  action: LoggedAction,
  source: ActionSource,
  actor = "",
  known?: Map<string, string>,
): Promise<void> {
  try {
    const ids = [...new Set(threadIds.filter(Boolean))];
    if (!ids.length) return;
    const account = (await box.me()).email.toLowerCase();
    const senders = known ?? (await sendersOf(box, ids));
    for (const t of ids) {
      await q(LOG_ACTION_SQL, [id(), owner, account, t, action, source, actor.slice(0, 120), senders.get(t) || "", COVERED_BY[action] || [action]]);
    }
  } catch (e) {
    log.error("mail_actions", e);
  }
}

// ── Gmail history ────────────────────────────────────────────────────────────────────────────

// Reads what changed in the mailbox since the last read and logs it (source "mailbox"), skipping what
// Sterling Mail or an agent already logged. The first read only sets the mark.
export async function syncHistory(owner: string, account: string, box?: MailProvider): Promise<{ logged: number }> {
  const mb = box || (await mailboxFor(owner, account));
  const row = (await q<{ history_id: string | null }>("select history_id from mail_study where owner_email = $1 and account_email = $2", [owner, account]))[0];
  const mark = row?.history_id || null;
  if (!mark) {
    const now = await mb.historyId();
    await q(
      `insert into mail_study (owner_email, account_email, history_id, synced_at) values ($1, $2, $3, now())
       on conflict (owner_email, account_email) do update set history_id = coalesce(mail_study.history_id, $3), synced_at = now()`,
      [owner, account, now],
    );
    return { logged: 0 };
  }
  const got = await mb.history(mark);
  if (!got) {
    // Gmail no longer has history that old: start again from now.
    await q(MOVE_HISTORY_SQL, [owner, account, mark, await mb.historyId()]);
    return { logged: 0 };
  }
  if (got.historyId === mark) {
    await q("update mail_study set synced_at = now() where owner_email = $1 and account_email = $2", [owner, account]);
    return { logged: 0 };
  }
  const moved = await q(MOVE_HISTORY_SQL, [owner, account, mark, got.historyId]);
  if (!moved.length) return { logged: 0 }; // another read got there first
  const actions = historyActions(got.records);
  if (!actions.length) return { logged: 0 };
  const senders = await sendersOf(mb, [...new Set(actions.map((a) => a.threadId))]);
  for (const a of actions) await logActions(owner, mb, [a.threadId], a.action, "mailbox", "", senders);
  return { logged: actions.length };
}

// The Inbox loading reads history too, at most every 2 minutes per inbox, after the response. It also
// keeps the study going: it starts by itself the first time an inbox is opened and takes a step each
// time after that until it's done (the cron carries it on as well). Nothing for the owner to press.
const lastSync = new Map<string, number>();
export async function syncSoon(owner: string, account: string, box: MailProvider): Promise<void> {
  const key = `${owner}\u0000${account}`;
  if (Date.now() - (lastSync.get(key) || 0) < 120_000) return;
  lastSync.set(key, Date.now());
  await syncHistory(owner, account, box).catch((e) => log.error("history sync", e, { account }));
  await keepStudying(owner, account, 15_000, box).catch((e) => log.error("mail study", e, { account }));
}

// Starts the study if it never ran, picks up one that stopped on an error, and takes a step. Once the
// headers are read, the profile of who the owner is gets written (writeIdentity).
export async function keepStudying(owner: string, account: string, budgetMs: number, box?: MailProvider): Promise<StudyStatus> {
  const s = await studyStatus(owner, account);
  if (s.status === "done") {
    // Waiting for an agent, or handed to a worker whose job lapsed: try again once a writer is there.
    const due = ["pending", "failed"].includes(s.identity) || (["waiting_agent", "running"].includes(s.identity) && !!(await profileWriter(owner)));
    if (due) await writeIdentity(owner, account, box);
    return studyStatus(owner, account);
  }
  if (s.status === "none") await startStudy(owner, account);
  if (s.status === "failed") await q("update mail_study set status = 'running', error = null where owner_email = $1 and account_email = $2 and status = 'failed'", [owner, account]);
  return studyStep(owner, account, budgetMs, box);
}

// ── The mailbox study ────────────────────────────────────────────────────────────────────────

export type StudyStatus = {
  account: string;
  status: "none" | "running" | "done" | "failed";
  days: number;
  threadsSeen: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  syncedAt: number | null;
  identity: "pending" | "running" | "waiting_agent" | "done" | "failed";
  identityAt: number | null;
  identityError: string | null;
  identityCost: number;
};
type StudyRow = {
  account_email: string;
  status: StudyStatus["status"];
  days: number;
  page_token: string | null;
  threads_seen: number;
  started_at: string | Date | null;
  finished_at: string | Date | null;
  error: string | null;
  history_id: string | null;
  synced_at: string | Date | null;
  identity_status: StudyStatus["identity"];
  identity_at: string | Date | null;
  identity_error: string | null;
  identity_cost: number | string;
};
const ms = (d: string | Date | null) => (d ? new Date(d).getTime() : null);
const toStatus = (account: string, r?: StudyRow): StudyStatus =>
  r
    ? {
        account,
        status: r.status,
        days: r.days,
        threadsSeen: r.threads_seen,
        startedAt: ms(r.started_at),
        finishedAt: ms(r.finished_at),
        error: r.error,
        syncedAt: ms(r.synced_at),
        identity: r.identity_status || "pending",
        identityAt: ms(r.identity_at),
        identityError: r.identity_error,
        identityCost: Number(r.identity_cost || 0),
      }
    : { account, status: "none", days: STUDY_DAYS, threadsSeen: 0, startedAt: null, finishedAt: null, error: null, syncedAt: null, identity: "pending", identityAt: null, identityError: null, identityCost: 0 };

export async function studyStatus(owner: string, account: string): Promise<StudyStatus> {
  const r = await q<StudyRow>("select * from mail_study where owner_email = $1 and account_email = $2", [owner, account]);
  return toStatus(account, r[0]);
}

// Starts (or starts again) the study of one inbox. What was counted before is cleared; a study
// already running is left alone.
export async function startStudy(owner: string, account: string, days = STUDY_DAYS): Promise<StudyStatus> {
  const cur = await studyStatus(owner, account);
  if (cur.status === "running") return cur;
  await q("delete from sender_habits where owner_email = $1 and account_email = $2", [owner, account]);
  await q(
    `insert into mail_study (owner_email, account_email, status, days, page_token, threads_seen, started_at, finished_at, error, running_at)
     values ($1, $2, 'running', $3, null, 0, now(), null, null, null)
     on conflict (owner_email, account_email) do update set status = 'running', days = $3, page_token = null, threads_seen = 0,
       started_at = now(), finished_at = null, error = null, running_at = null`,
    [owner, account, days],
  );
  return studyStatus(owner, account);
}

// One step of a running study: pages until `budgetMs` is used up, then saves where it got to.
export async function studyStep(owner: string, account: string, budgetMs = 20_000, box?: MailProvider): Promise<StudyStatus> {
  const claimed = await q<StudyRow>(CLAIM_STUDY_SQL, [owner, account]);
  if (!claimed[0]) return studyStatus(owner, account);
  const s = claimed[0];
  const started = Date.now();
  let token = s.page_token || undefined;
  let seen = s.threads_seen;
  try {
    const mb = box || (await mailboxFor(owner, account));
    const me = await myAddresses(owner);
    me.add(account.toLowerCase());
    for (;;) {
      // Asked page by page: an inbox removed while it is being read is read no further (C13).
      if (!(await stillOwns(owner, account))) throw new HttpError(403, "This inbox can't be read now: it was removed, or the account can't be used");
      const page = await mb.studyPage(s.days, token);
      const facts: Facts[] = pageFacts(page.threads, me, Date.now());
      if (facts.length) await q(ADD_HABITS_SQL, [owner, account, factsJson(facts)]);
      seen += page.threads.length;
      token = page.next;
      if (!token) {
        await q("update mail_study set status = 'done', page_token = null, threads_seen = $3, finished_at = now() where owner_email = $1 and account_email = $2", [owner, account, seen]);
        // From here on, Gmail's history keeps the picture current.
        if (!s.history_id) await syncHistory(owner, account, mb).catch(() => undefined);
        break;
      }
      await q("update mail_study set page_token = $3, threads_seen = $4 where owner_email = $1 and account_email = $2", [owner, account, token, seen]);
      if (Date.now() - started > budgetMs) break;
    }
  } catch (e) {
    const msg = ownWordsOnly(e);
    log.error("mail study", e, { account });
    await q("update mail_study set status = 'failed', error = $3 where owner_email = $1 and account_email = $2", [owner, account, msg.slice(0, 300)]);
  } finally {
    await q("update mail_study set running_at = null where owner_email = $1 and account_email = $2", [owner, account]);
  }
  return studyStatus(owner, account);
}

// The cron: keeps running studies going and reads every studied inbox's history.
export async function learnDue(budgetMs = 60_000): Promise<{ studies: number; synced: number; logged: number }> {
  const rows = await q<{ owner_email: string; account_id: string; account_email: string; status: string; identity_status: string; history_id: string | null }>(
    "select owner_email, account_id, account_email, status, identity_status, history_id from mail_study",
  );
  let studies = 0;
  let synced = 0;
  let logged = 0;
  const share = Math.max(10_000, Math.floor(budgetMs / Math.max(1, rows.filter((r) => r.status !== "done").length)));
  // Each inbox in its own account (lib/scope.ts), so the actions and habits it writes land there.
  for (const r of rows) {
    try {
      await withAccount(r.account_id, async () => {
        // Removed inboxes and removed owners are never read again (C13).
        if (!(await stillOwns(r.owner_email, r.account_email))) return;
        if (r.status !== "done" || r.identity_status !== "done") {
          await keepStudying(r.owner_email, r.account_email, share);
          studies++;
        }
        if (r.history_id) {
          logged += (await syncHistory(r.owner_email, r.account_email)).logged;
          synced++;
        }
      });
    } catch (e) {
      log.error("learnDue", e, { account: r.account_email });
    }
  }
  return { studies, synced, logged };
}

// ── What the page shows ──────────────────────────────────────────────────────────────────────

type HRow = {
  email: string;
  name: string;
  domain: string;
  list_id: string;
  threads: number;
  received: number;
  opened: number;
  replied_threads: number;
  archived_unread: number;
  starred_threads: number;
  labelled_threads: number;
  sent_to: number;
  nudges: number;
  unanswered: number;
  reply_ms: number[] | string;
  unsubscribable: boolean;
  last_at: string | Date | null;
};
const toFacts = (r: HRow): Facts => ({
  email: r.email,
  name: r.name,
  domain: r.domain,
  listId: r.list_id,
  threads: r.threads,
  received: r.received,
  opened: r.opened,
  repliedThreads: r.replied_threads,
  archivedUnread: r.archived_unread,
  starredThreads: r.starred_threads,
  labelledThreads: r.labelled_threads,
  sentTo: r.sent_to,
  nudges: r.nudges,
  unanswered: r.unanswered,
  replyMs: typeof r.reply_ms === "string" ? (JSON.parse(r.reply_ms) as number[]) : r.reply_ms || [],
  unsubscribable: r.unsubscribable,
  lastAt: ms(r.last_at) || 0,
});

export async function senderHabits(owner: string, account: string): Promise<Facts[]> {
  return (await q<HRow>("select * from sender_habits where owner_email = $1 and account_email = $2", [owner, account])).map(toFacts);
}

export type ActionCounts = { days: number; total: number; bySource: Record<string, number>; byAction: Record<string, number> };
export async function recentActions(owner: string, account: string, days = 30): Promise<ActionCounts> {
  const rows = await q<{ source: string; action: string; n: string | number }>(
    `select source, action, count(*) as n from mail_actions where owner_email = $1 and account_email = $2 and at > now() - ($3::int * interval '1 day')
     group by source, action`,
    [owner, account, days],
  );
  const out: ActionCounts = { days, total: 0, bySource: {}, byAction: {} };
  for (const r of rows) {
    const n = Number(r.n);
    out.total += n;
    out.bySource[r.source] = (out.bySource[r.source] || 0) + n;
    out.byAction[r.action] = (out.byAction[r.action] || 0) + n;
  }
  return out;
}

export async function overview(owner: string, account: string): Promise<{ study: StudyStatus; groups: HabitGroups | null; actions: ActionCounts }> {
  const study = await studyStatus(owner, account);
  const groups = study.threadsSeen ? habitGroups(await senderHabits(owner, account), study.threadsSeen) : null;
  return { study, groups, actions: await recentActions(owner, account) };
}

// ── The persona ──────────────────────────────────────────────────────────────────────────────

export async function getPersona(owner: string, account: string, fallbackName: string): Promise<Persona> {
  const r = await q<{ profile: unknown }>("select profile from mail_profile where owner_email = $1 and account_email = $2", [owner, account]);
  const p = profileOut(r[0]?.profile);
  return cleanPersona((p as { persona?: unknown } | undefined)?.persona, fallbackName);
}

// The persona the agents use: the saved one; a missing "about" line comes from the profile of who
// the owner is (writeIdentity), else the inbox's signature (signatureAbout). `context` is what the
// profile says about them, for the triage prompt.
export async function personaFor(owner: string, account: string, box: MailProvider): Promise<Persona & { autoAbout: string; context: string }> {
  const p = await getPersona(owner, account, (await box.me()).name);
  const id = await getIdentity(owner, account);
  let autoAbout = id?.about || "";
  if (!autoAbout) {
    const sig = await box.signature().catch(() => ({ html: "" }));
    autoAbout = signatureAbout(htmlToText(sig.html || ""), p.name);
  }
  return { ...p, about: p.about || autoAbout, autoAbout, context: identityContext(id) };
}

// ── Who the owner is (lib/identity.ts) ───────────────────────────────────────────────────────

async function profileJson(owner: string, account: string): Promise<Record<string, unknown>> {
  const r = await q<{ profile: unknown }>("select profile from mail_profile where owner_email = $1 and account_email = $2", [owner, account]);
  const p = profileOut(r[0]?.profile);
  return (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
}

// Whether an agent wrote this profile (then nothing in it backs up a draft, C11). One from before that was
// recorded is told by the run that saved it.
export async function writtenByAgent(owner: string, account: string, id: StoredIdentity | null): Promise<boolean> {
  if (!id || id.by) return id?.by === "agent";
  const [r] = await q<{ engine: string }>("select engine from skill_outcomes where owner_email = $1 and account_email = $2 and skill = 'profile' and status in ('ok', 'done') order by created_at desc limit 1", [owner, account]);
  return r?.engine === "agent";
}

export async function getIdentity(owner: string, account: string): Promise<StoredIdentity | null> {
  const id = (await profileJson(owner, account)).identity as StoredIdentity | undefined;
  return id && typeof id === "object" && id.summary !== undefined ? id : null;
}

// Everything code gathers for the profile: the owner's own sent mail (their words only), recent
// personal mail from others, who they deal with most, their labels and signature.
export async function identityMaterialFor(owner: string, account: string, box: MailProvider, maxChars = MAX_MATERIAL): Promise<{ material: string; known: Set<string>; emailsRead: number }> {
  const me = await box.me();
  const persona = await getPersona(owner, account, me.name);
  const days = (await studyStatus(owner, account)).days || STUDY_DAYS;
  const [sent, others, labels, sig, habits, mine] = await Promise.all([
    box.textSample("sent", days, SENT_SAMPLES),
    box.textSample("others", days, OTHER_SAMPLES),
    box.userLabels().catch(() => []),
    box.signature().catch(() => ({ html: "" })),
    senderHabits(owner, account),
    myAddresses(owner),
  ]);
  mine.add(account);
  const people = habits
    .filter((f) => !mine.has(f.email))
    .sort((a, b) => b.sentTo + 2 * b.repliedThreads + 0.2 * b.received - (a.sentTo + 2 * a.repliedThreads + 0.2 * a.received))
    .slice(0, 60)
    .map((f) => ({ email: f.email, name: f.name, received: f.received, replied: f.repliedThreads, sentTo: f.sentTo }));
  const known = new Set([...habits.map((f) => f.email), ...sent.flatMap((m) => m.to), ...others.map((m) => m.from)].filter((e) => e && !mine.has(e)));
  const material = identityMaterial({ name: persona.name, email: account, addresses: [...mine], signature: htmlToText(sig.html || "").trim() }, sent, others, people, labels, Date.now()).slice(0, maxChars);
  return { material, known, emailsRead: sent.length + others.length };
}

// Keeps a profile: checked (cleanIdentity), stored in mail_profile, the study row marked done.
export async function saveIdentity(owner: string, account: string, raw: unknown, model: string, emailsRead: number, known?: Set<string>, costUsd = 0, by?: "agent"): Promise<StoredIdentity> {
  const k = known ?? new Set((await senderHabits(owner, account)).map((f) => f.email));
  const id: StoredIdentity = { ...cleanIdentity(raw, k), model: model.slice(0, 80), at: Date.now(), emailsRead, by: by ?? "server" };
  await q(
    profileSetSql("identity"),
    [owner, account, profileIn(id)],
  );
  await q(
    `update mail_study set identity_status = 'done', identity_at = now(), identity_error = null, identity_cost = $3, identity_running_at = null
     where owner_email = $1 and account_email = $2`,
    [owner, account, costUsd],
  );
  return id;
}

// An agent's scheduled pass (profile_material only_due) takes the writing: false when it isn't due
// or someone else has it.
export async function claimIdentity(owner: string, account: string): Promise<boolean> {
  return (await q(CLAIM_IDENTITY_SQL, [owner, account])).length > 0;
}

// What writes the profile (Settings → AI connections → Your profile): by default Claude Sonnet when an
// Anthropic key is set, or any connected provider's model chosen there.
export async function profileRunner(owner: string) {
  return resolveProfile(await profileChoice(owner), await providerStates(owner));
}

// Can it be written now (not left for an agent)? The `profile` skill's route (lib/skills/profile.ts):
// the model chosen in Settings → AI connections → Your profile, by default Claude Sonnet when an
// Anthropic key is set; else a worker that is online (Claude Code on the owner's always-on computer);
// else, on Automatic, the plan's models where the edition has them (the cloud's gateway).
export async function profileWriter(owner: string): Promise<boolean> {
  const route = await planSkill(profileSkill, owner, { host: serverHost(), choice: await profileChoice(owner) });
  return route.plan.ok && route.plan.attempts[0].engine !== "agent";
}

// Writes the profile with the `profile` skill: on the server with that model, or as a profile job for
// the worker (lib/jobresult.ts saves the answer; the status stays running until then). With neither
// it waits for an agent: Claude Code picks it up over MCP (profile_material, save_profile), on its plan.
export async function writeIdentity(owner: string, account: string, box?: MailProvider): Promise<void> {
  const claimed = await q(CLAIM_IDENTITY_SQL, [owner, account]);
  if (!claimed[0]) return;
  const waitForAgent = () => q("update mail_study set identity_status = 'waiting_agent', identity_running_at = null where owner_email = $1 and account_email = $2", [owner, account]);
  try {
    let known = new Set<string>();
    let emailsRead = 0;
    const input = async (): Promise<ProfileInput> => {
      const m = await identityMaterialFor(owner, account, box || (await mailboxFor(owner, account)));
      known = m.known;
      emailsRead = m.emailsRead;
      return { material: m.material, known: [...m.known], emailsRead: m.emailsRead };
    };
    const r = await runSkill(profileSkill, owner, input, { host: serverHost(), account, choice: await profileChoice(owner), oneLiveJob: true });
    if (r.kind === "refused" || r.kind === "handoff") await waitForAgent();
    else if (r.kind === "failed") throw r.error;
    else if (r.kind === "answer") {
      const id = await saveIdentity(owner, account, r.value, r.label, emailsRead, known, r.costUsd);
      await linkRun(r.runId, { items: id.people.length, outcome: "saved" });
    }
    // queued: the worker answers later; busy: it already has this inbox's profile.
  } catch (e) {
    log.error("identity", e, { account });
    await q("update mail_study set identity_status = 'failed', identity_at = now(), identity_error = $3, identity_running_at = null where owner_email = $1 and account_email = $2", [
      owner,
      account,
      ownWordsOnly(e).slice(0, 300),
    ]);
  }
}

// "Write it again" on the page: back to pending; the next step writes it.
export async function resetIdentity(owner: string, account: string): Promise<void> {
  await q("update mail_study set identity_status = 'pending', identity_error = null, identity_running_at = null where owner_email = $1 and account_email = $2", [owner, account]);
}

export async function savePersona(owner: string, account: string, persona: unknown, fallbackName: string): Promise<Persona> {
  const clean = cleanPersona(persona, fallbackName);
  await q(
    profileSetSql("persona"),
    [owner, account, profileIn(clean)],
  );
  return clean;
}

// A profile job the worker couldn't do: shown on the page; retried after 6 hours like any failure.
export async function identityFailed(owner: string, account: string, error: string): Promise<void> {
  await q("update mail_study set identity_status = 'failed', identity_at = now(), identity_error = $3, identity_running_at = null where owner_email = $1 and account_email = $2", [
    owner,
    account,
    error.slice(0, 300),
  ]);
}
