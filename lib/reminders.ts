import "server-only";
import { q } from "./db.ts";
import { newId } from "./store.ts";
import { HttpError, isDemo } from "./auth.ts";
import { ownWordsOnly } from "./errors.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { htmlToText } from "./mime.ts";
import { cleanSettings, decide, defaultRemindAt, movesToFollowUp, replyAfter, returnsTo, wantsAutoReminder, type ReminderSettings, type RemindCondition } from "./remind.ts";
import type { OutgoingMail, Person, ReminderInfo, ThreadSummary } from "./types.ts";
import { log } from "./log.ts";
import { DEMO_OWNER } from "./persona.ts";

// Follow-up reminders (docs/SPEC.md "Reminders"). One waiting reminder per conversation and inbox.
// When its time comes and nobody else has written since it was set ("if no reply"), the
// conversation goes to the Follow up folder (Gmail label "Follow up"), unread; a "regardless"
// reminder goes back to the Inbox. A reply cancels a waiting one, and takes a conversation out of
// Follow up (the reply itself is in the Inbox). The check runs from the Vercel cron and whenever
// the app loads the Inbox.

type Row = {
  id: string;
  owner_email: string;
  account_email: string;
  thread_id: string;
  subject: string;
  recipients: Person[] | string;
  since: string | Date;
  remind_at: string | Date | null;
  condition: string;
  auto: boolean;
  status: string;
  detail: string;
  returned_at: string | Date | null;
  returned_to?: string;
  cleared_at?: string | Date | null;
  created_at: string | Date;
};

export type Reminder = ReminderInfo & {
  owner: string;
  account: string;
  threadId: string;
  subject: string;
  recipients: Person[];
  detail: string;
  cleared: boolean; // left the Follow up folder (done, answered, reminded again)
  createdAt: number;
};

const ms = (v: string | Date | null) => (v === null ? null : new Date(v).getTime());

function toReminder(r: Row): Reminder {
  return {
    id: r.id,
    owner: r.owner_email,
    account: r.account_email,
    threadId: r.thread_id,
    subject: r.subject,
    recipients: typeof r.recipients === "string" ? JSON.parse(r.recipients) : r.recipients || [],
    since: ms(r.since)!,
    at: ms(r.remind_at),
    condition: r.condition === "always" ? "always" : "no_reply",
    auto: !!r.auto,
    status: (r.status === "firing" ? "pending" : r.status) as Reminder["status"],
    detail: r.detail,
    returnedAt: ms(r.returned_at),
    returnedTo: r.returned_to === "followup" ? "followup" : "inbox",
    cleared: !!r.cleared_at,
    createdAt: ms(r.created_at)!,
  };
}

export const info = (r: Reminder): ReminderInfo => ({ id: r.id, status: r.status, at: r.at, condition: r.condition, auto: r.auto, since: r.since, returnedAt: r.returnedAt, ...(r.status === "returned" ? { returnedTo: r.returnedTo } : {}) });

// ---------- settings (Settings → Reminders) ----------

export async function getSettings(owner: string): Promise<ReminderSettings> {
  const rows = await q<{ settings: unknown }>("select settings from reminder_settings where owner_email = $1", [owner]);
  const raw = rows[0]?.settings;
  return cleanSettings(typeof raw === "string" ? JSON.parse(raw) : raw);
}

export async function saveSettings(owner: string, s: ReminderSettings): Promise<ReminderSettings> {
  const clean = cleanSettings(s);
  await q(
    `insert into reminder_settings (owner_email, settings) values ($1, $2::jsonb)
     on conflict (owner_email) do update set settings = excluded.settings, updated_at = now()`,
    [owner, JSON.stringify(clean)],
  );
  return clean;
}

// ---------- setting and cancelling ----------

export async function setReminder(input: {
  owner: string;
  account: string;
  threadId: string;
  subject: string;
  recipients: Person[];
  at: number | null;
  condition: RemindCondition;
  auto: boolean;
  since?: number;
}): Promise<Reminder & { leftFollowUp: boolean }> {
  // A new reminder replaces the one waiting on this conversation, and one in Follow up is waiting
  // again (the caller takes the label off: leaveFollowUp).
  const left = await clearFollowUps(input.account, [input.threadId], "Reminded again");
  await q(
    `update reminders set status = 'cancelled', detail = 'Replaced by a new reminder', updated_at = now()
     where account_email = $1 and thread_id = $2 and status in ('pending', 'firing')`,
    [input.account, input.threadId],
  );
  const rows = await q<Row>(
    `insert into reminders (id, owner_email, account_email, thread_id, subject, recipients, since, remind_at, condition, auto)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10) returning *`,
    [
      newId(9),
      input.owner,
      input.account,
      input.threadId,
      input.subject.slice(0, 500),
      JSON.stringify(input.recipients.slice(0, 50)),
      new Date(input.since ?? Date.now()),
      input.at === null ? null : new Date(input.at),
      input.condition,
      input.auto,
    ],
  );
  return { ...toReminder(rows[0]), leftFollowUp: left.length > 0 };
}

// Remind me on one conversation, as H does: the reminder goes on (replacing a waiting one) and a
// conversation in the Inbox leaves it until then. `condition` defaults to "if no reply" for your own
// sent mail, "regardless" otherwise. Used by set_reminder and by approved agent proposals.
export async function remindThread(owner: string, box: MailProvider, threadId: string, at: number | null, condition?: RemindCondition): Promise<{ reminder: Reminder; leftInbox: boolean; account: string }> {
  const me = (await box.me()).email;
  const meta = await box.threadMeta(threadId);
  if (!meta) throw new Error("No such conversation in this inbox");
  const last = meta.messages[meta.messages.length - 1];
  const reminder = await setReminder({
    owner,
    account: me,
    threadId,
    subject: meta.subject,
    recipients: (last.fromMe ? [...last.to, ...last.cc] : [last.from]).filter((p) => p.email.toLowerCase() !== me.toLowerCase()),
    at,
    condition: condition || (last.fromMe ? "no_reply" : "always"),
    auto: false,
  });
  if (meta.inInbox) await box.act([threadId], "done");
  if (reminder.leftFollowUp) await box.act([threadId], "unfollowup");
  return { reminder, leftInbox: meta.inInbox, account: me };
}

export async function cancelReminder(owner: string, account: string, threadId: string, detail = "Cancelled"): Promise<number> {
  const rows = await q(
    `update reminders set status = 'cancelled', detail = $4, updated_at = now()
     where owner_email = $1 and account_email = $2 and thread_id = $3 and status in ('pending', 'firing') returning id`,
    [owner, account, threadId, detail],
  );
  return rows.length;
}

export async function listReminders(owner: string, opts: { account?: string; status?: Reminder["status"][]; limit?: number } = {}): Promise<Reminder[]> {
  await demoSeed(owner);
  const status = opts.status?.length ? opts.status : ["pending"];
  const rows = await q<Row>(
    `select * from reminders where owner_email = $1 and ($2::text = '' or account_email = $2)
       and (status = any($3::text[]) or (status = 'firing' and 'pending' = any($3::text[])))
     order by coalesce(remind_at, 'infinity'::timestamptz), created_at limit $4`,
    [owner, opts.account || "", status, Math.min(500, opts.limit || 200)],
  );
  return rows.map(toReminder);
}

// The reminder to show on each conversation: the waiting one, else one that came back in the
// last 30 days.
export async function remindersFor(account: string, threadIds: string[]): Promise<Record<string, ReminderInfo>> {
  if (!threadIds.length) return {};
  const rows = await q<Row>(
    `select * from reminders where account_email = $1 and thread_id = any($2::text[])
       and (status in ('pending', 'firing') or (status = 'returned' and (returned_at > now() - interval '30 days' or (returned_to = 'followup' and cleared_at is null))))
     order by created_at`,
    [account, threadIds],
  );
  const out: Record<string, ReminderInfo> = {};
  for (const r of rows.map(toReminder)) {
    const had = out[r.threadId];
    if (!had || r.status === "pending" || had.status !== "pending") out[r.threadId] = info(r);
  }
  return out;
}

// When each conversation last came back from a reminder (any age): the Inbox cleanup leaves those
// alone unless the owner wrote again after it (lib/inboxrules.ts isSentClutter).
export async function lastReturned(account: string, threadIds: string[]): Promise<Map<string, number>> {
  if (!threadIds.length) return new Map();
  const rows = await q<{ thread_id: string; returned_at: string | Date }>(
    `select thread_id, max(returned_at) as returned_at from reminders
     where account_email = $1 and thread_id = any($2::text[]) and status = 'returned' and returned_at is not null
     group by thread_id`,
    [account, threadIds],
  );
  return new Map(rows.map((r) => [r.thread_id, new Date(r.returned_at).getTime()]));
}

// Conversations that came back to the Inbox recently; it puts them at the top by the time they returned.
export async function recentlyReturned(account: string): Promise<{ threadId: string; returnedAt: number }[]> {
  const rows = await q<{ thread_id: string; returned_at: string | Date }>(
    `select thread_id, max(returned_at) as returned_at from reminders
     where account_email = $1 and status = 'returned' and returned_to = 'inbox' and returned_at > now() - interval '14 days'
     group by thread_id order by 2 desc limit 50`,
    [account],
  );
  return rows.map((r) => ({ threadId: r.thread_id, returnedAt: ms(r.returned_at)! }));
}

// ---------- the Follow up folder ----------

// Takes conversations out of Follow up in the database (Done, a reply, Remind me again, a sent
// follow-up). Returns the ones that were in it.
export async function clearFollowUps(account: string, threadIds: string[], detail: string): Promise<string[]> {
  if (!threadIds.length) return [];
  const rows = await q<{ thread_id: string }>(
    `update reminders set cleared_at = now(), detail = $3, updated_at = now()
     where account_email = $1 and thread_id = any($2::text[]) and status = 'returned' and returned_to = 'followup' and cleared_at is null
     returning thread_id`,
    [account, threadIds, detail],
  );
  return [...new Set(rows.map((r) => r.thread_id))];
}

// The same, and the Gmail label comes off. Never throws: it rides along with other work.
export async function leaveFollowUp(box: MailProvider, account: string, threadIds: string[], detail: string): Promise<string[]> {
  try {
    const left = await clearFollowUps(account, threadIds, detail);
    if (left.length) await box.act(left, "unfollowup");
    return left;
  } catch (e) {
    log.error("leave follow up", e);
    return [];
  }
}

// Undo of Done in the Follow up folder: back in the folder (the caller puts the label back).
export async function reopenFollowUps(account: string, threadIds: string[]): Promise<number> {
  if (!threadIds.length) return 0;
  const rows = await q(
    `update reminders set cleared_at = null, detail = 'Moved to Follow up', updated_at = now()
     where id in (select distinct on (thread_id) id from reminders
                  where account_email = $1 and thread_id = any($2::text[]) and status = 'returned' and returned_to = 'followup'
                  order by thread_id, returned_at desc)
     returning id`,
    [account, threadIds],
  );
  return rows.length;
}

// The count on the Follow up folder.
export async function followUpCount(account: string): Promise<number> {
  const rows = await q<{ n: string | number }>(
    `select count(distinct thread_id) as n from reminders where account_email = $1 and status = 'returned' and returned_to = 'followup' and cleared_at is null`,
    [account],
  );
  return Number(rows[0]?.n || 0);
}

// What's in the Follow up folder: the conversations carrying the label, newest return first.
// Someone answered (their message is the newest) → out of the folder; the reply is in the Inbox.
// Rows whose label was taken off elsewhere (Gmail, the phone) leave the count too.
export async function listFollowUps(box: MailProvider, account: string, page?: string): Promise<{ threads: ThreadSummary[]; next?: string; count: number }> {
  const res = await box.list("followup", undefined, page);
  const rem = await remindersFor(account, res.threads.map((t) => t.id));
  const answered = res.threads.filter((t) => !t.lastFromMe && rem[t.id]?.returnedTo === "followup").map((t) => t.id);
  if (answered.length) await leaveFollowUp(box, account, answered, "Answered");
  const threads = res.threads
    .filter((t) => !answered.includes(t.id))
    .map((t) => {
      const r = rem[t.id];
      return r ? { ...t, reminder: { ...r, sentAt: t.date }, date: r.returnedAt && r.returnedAt > t.date ? r.returnedAt : t.date } : t;
    })
    .sort((a, b) => b.date - a.date);
  if (!page && !res.next) {
    // The whole folder is here: anything the table still counts that isn't labelled has left it.
    const open = await q<{ thread_id: string }>(
      `select distinct thread_id from reminders where account_email = $1 and status = 'returned' and returned_to = 'followup' and cleared_at is null`,
      [account],
    );
    const shown = new Set(res.threads.map((t) => t.id));
    const gone = open.map((r) => r.thread_id).filter((id) => !shown.has(id));
    if (gone.length) await clearFollowUps(account, gone, "Label removed");
  }
  return { threads, next: res.next, count: await followUpCount(account) };
}

// Waiting-on names for the rows: the reminder's own recipients (the table keeps them).
export async function waitingOn(account: string, threadIds: string[]): Promise<Record<string, Person[]>> {
  if (!threadIds.length) return {};
  const rows = await q<{ thread_id: string; recipients: Person[] | string }>(
    `select distinct on (thread_id) thread_id, recipients from reminders
     where account_email = $1 and thread_id = any($2::text[]) and status = 'returned' order by thread_id, returned_at desc`,
    [account, threadIds],
  );
  return Object.fromEntries(rows.map((r) => [r.thread_id, typeof r.recipients === "string" ? JSON.parse(r.recipients) : r.recipients || []]));
}

// ---------- the one-time move (Settings → Reminders) ----------

// Conversations in the Inbox only because a follow-up reminder brought them back before the
// Follow up folder existed (lib/remind.ts movesToFollowUp). Read-only; Gmail reads one at a time,
// paced, inside `budgetMs`. `only` limits it to those conversations (the move rechecks its ids
// with the same rule the count used).
export async function inboxFollowUps(owner: string, box: MailProvider, budgetMs = 60_000, only?: string[]): Promise<{ threads: { id: string; subject: string; returnedAt: number }[]; complete: boolean }> {
  const account = (await box.me()).email;
  const rows = await q<Row>(
    `select distinct on (thread_id) * from reminders r
     where owner_email = $1 and account_email = $2 and status = 'returned' and condition = 'no_reply' and returned_to = 'inbox'
       and ($3::text[] is null or thread_id = any($3::text[]))
       and not exists (select 1 from reminders p where p.account_email = r.account_email and p.thread_id = r.thread_id
                       and (p.status in ('pending', 'firing') or (p.status = 'returned' and p.returned_to = 'followup' and p.cleared_at is null)))
     order by thread_id, returned_at desc`,
    [owner, account, only ?? null],
  );
  const owned = await mine(owner);
  const stopAt = Date.now() + budgetMs;
  const out: { id: string; subject: string; returnedAt: number }[] = [];
  let complete = true;
  for (const r of rows.map(toReminder).sort((a, b) => (b.returnedAt || 0) - (a.returnedAt || 0))) {
    if (Date.now() > stopAt) {
      complete = false;
      break;
    }
    const meta = await box.threadMeta(r.threadId).catch(() => undefined);
    if (meta && movesToFollowUp(r, meta, owned)) out.push({ id: r.threadId, subject: r.subject, returnedAt: r.returnedAt! });
    if (!isDemo()) await new Promise((ok) => setTimeout(ok, 250)); // ~4 reads a second, well inside Gmail's limit
  }
  return { threads: out, complete };
}

// Moves those conversations into Follow up (label on, out of the Inbox), or back with `undo`.
export async function moveToFollowUp(box: MailProvider, threadIds: string[], undo = false): Promise<number> {
  const account = (await box.me()).email;
  if (!threadIds.length) return 0;
  if (undo) {
    await box.act(threadIds, "unfollowup");
    await box.act(threadIds, "undone");
  } else await box.act(threadIds, "followup");
  const rows = await q(
    `update reminders set returned_to = $3, cleared_at = null, detail = $4, updated_at = now()
     where id in (select distinct on (thread_id) id from reminders
                  where account_email = $1 and thread_id = any($2::text[]) and status = 'returned' and condition = 'no_reply'
                  order by thread_id, returned_at desc)
     returning id`,
    [account, threadIds, undo ? "inbox" : "followup", undo ? "Auto reminder returned" : "Moved to Follow up"],
  );
  return rows.length;
}

// Every address that is the owner: replies from these never count.
async function mine(owner: string): Promise<Set<string>> {
  if (isDemo()) return new Set([owner, DEMO_OWNER]);
  const { listAccounts } = await import("./accounts.ts");
  return new Set((await listAccounts(owner)).map((a) => a.email.toLowerCase()).concat(owner.toLowerCase()));
}

// ---------- on send ----------

// After an email goes out: the writer's own "Remind me" choice, else the auto reminder rule.
// Never throws; a send that went out must not look failed because of a reminder.
export async function reminderAfterSend(owner: string, account: string, mail: OutgoingMail, threadId: string): Promise<Reminder | null> {
  try {
    const recipients = [...mail.to, ...mail.cc, ...mail.bcc];
    const base = { owner, account, threadId, subject: mail.subject || "(no subject)", recipients, since: Date.now() };
    const choice = mail.remind;
    if (choice && "off" in choice) {
      await cancelReminder(owner, account, threadId, "Turned off when sending");
      return null;
    }
    if (choice) return await setReminder({ ...base, at: choice.at, condition: choice.condition, auto: false });
    const s = await getSettings(owner);
    const settings = { ...s, tz: mail.tz || s.tz };
    if (!wantsAutoReminder(settings, htmlToText(mail.html), recipients, await mine(owner), account.split("@")[1]?.toLowerCase())) return null;
    return await setReminder({ ...base, at: defaultRemindAt(Date.now(), settings), condition: settings.condition, auto: true });
  } catch (e) {
    log.error("reminder after send", e);
    return null;
  }
}

// ---------- the check ----------

export type RunResult = { returned: number; cancelled: number; failed: number };

async function finish(id: string, status: string, detail: string, returnedTo?: "inbox" | "followup") {
  // Only a reminder this check holds: one cancelled meanwhile (its inbox was removed) stays cancelled.
  if (returnedTo) await q(`update reminders set status = $2, detail = $3, updated_at = now(), returned_at = now(), returned_to = $4, cleared_at = null where id = $1 and status = 'firing'`, [id, status, detail, returnedTo]);
  else await q(`update reminders set status = $2, detail = $3, updated_at = now() where id = $1 and status = 'firing'`, [id, status, detail]);
}

// Brings due conversations back. Each reminder is claimed with one conditional update, so the cron
// and an open app running at the same moment never return the same one twice.
export async function runDue(opts: { owner?: string; limit?: number } = {}): Promise<RunResult> {
  const out: RunResult = { returned: 0, cancelled: 0, failed: 0 };
  // A check that died halfway (timeout) leaves rows in 'firing'; give them back after 10 minutes.
  await q(`update reminders set status = 'pending' where status = 'firing' and updated_at < now() - interval '10 minutes'`);
  const due = await q<Row>(
    `select * from reminders where status = 'pending' and remind_at <= now() and ($1::text = '' or owner_email = $1)
     order by remind_at limit $2`,
    [opts.owner || "", Math.min(100, opts.limit || 25)],
  );
  const boxes = new Map<string, Promise<MailProvider>>();
  const mineCache = new Map<string, Promise<Set<string>>>();
  const settingsCache = new Map<string, Promise<ReminderSettings>>();
  for (const row of due) {
    const claimed = await q<Row>(`update reminders set status = 'firing', updated_at = now() where id = $1 and status = 'pending' returning *`, [row.id]);
    if (!claimed[0]) continue;
    const r = toReminder(claimed[0]);
    try {
      const key = `${r.owner}\u0000${r.account}`;
      if (!boxes.has(key)) boxes.set(key, mailboxFor(r.owner, r.account));
      if (!mineCache.has(r.owner)) mineCache.set(r.owner, mine(r.owner));
      if (!settingsCache.has(r.owner)) settingsCache.set(r.owner, getSettings(r.owner));
      const box = await boxes.get(key)!;
      const meta = await box.threadMeta(r.threadId);
      if (!meta) {
        await finish(r.id, "cancelled", "The conversation was deleted");
        out.cancelled++;
        continue;
      }
      const owned = await mineCache.get(r.owner)!;
      const d = decide({ remindAt: r.at, condition: r.condition, since: r.since }, meta.messages, owned, Date.now());
      if (d === "cancel") {
        const who = replyAfter(meta.messages, r.since, owned)?.from;
        await finish(r.id, "replied", `Replied by ${who?.name || who?.email || "someone"}`);
        out.cancelled++;
      } else if (d === "return") {
        // "If no reply" → the Follow up folder; "regardless" → the Inbox (lib/remind.ts returnsTo).
        const to = returnsTo(r, await settingsCache.get(r.owner)!);
        await box.act([r.threadId], to === "followup" ? "followup" : "undone");
        await box.act([r.threadId], "unread");
        await finish(r.id, "returned", to === "followup" ? "Moved to Follow up" : r.auto ? "Auto reminder returned" : "Reminder returned", to);
        out.returned++;
      } else {
        await finish(r.id, "pending", "");
      }
    } catch (e) {
      // Refused (the inbox or the person was removed, the account can't be used now, Gmail said no): put off
      // a day, so it keeps nobody else's waiting. Never cancelled here: a wrong setting refuses everyone, and
      // removing an inbox cancels its reminders itself (lib/mailboxes.ts UNLINK_SQL).
      if (e instanceof HttpError && (e.status === 403 || e.status === 402)) {
        await q("update reminders set status = 'pending', remind_at = now() + interval '1 day', detail = 'Waiting: the inbox could not be opened', updated_at = now() where id = $1 and status = 'firing'", [r.id]);
        continue;
      }
      // Back to waiting; the next check tries again.
      await finish(r.id, "pending", `Last check failed: ${ownWordsOnly(e)}`.slice(0, 300));
      out.failed++;
    }
  }
  return out;
}

// Reminders still waiting that someone has already answered ("if no reply") are cancelled, so the
// Reminders folder only lists conversations still waiting on a reply.
export async function cancelAnswered(owner: string, account: string, limit = 30): Promise<number> {
  const rows = await q<Row>(
    `select * from reminders where owner_email = $1 and account_email = $2 and status = 'pending' and condition = 'no_reply'
     order by coalesce(remind_at, 'infinity'::timestamptz) limit $3`,
    [owner, account, limit],
  );
  if (!rows.length) return 0;
  const box = await mailboxFor(owner, account);
  const owned = await mine(owner);
  let n = 0;
  for (const r of rows.map(toReminder)) {
    const meta = await box.threadMeta(r.threadId).catch(() => undefined);
    if (meta === undefined) continue;
    const reply = meta ? replyAfter(meta.messages, r.since, owned) : null;
    if (!meta || reply) {
      const done = await q(`update reminders set status = $2, detail = $3, updated_at = now() where id = $1 and status = 'pending' returning id`, [
        r.id,
        meta ? "replied" : "cancelled",
        meta ? `Replied by ${reply!.from.name || reply!.from.email}` : "The conversation was deleted",
      ]);
      n += done.length;
    }
  }
  return n;
}

// While the app is open it loads the Inbox every minute; that also runs this owner's due
// reminders, at most every 20 seconds per server instance.
export async function runDueSoon(owner: string): Promise<RunResult | null> {
  const g = globalThis as unknown as { __smRemindRun?: Map<string, number> };
  const last = (g.__smRemindRun ??= new Map());
  if (Date.now() - (last.get(owner) || 0) < 20_000) return null;
  last.set(owner, Date.now());
  await demoSeed(owner);
  return runDue({ owner, limit: 10 });
}

// ---------- demo mailbox ----------

// Reminders on the demo mailbox's sent mail (lib/demo.ts t15–t18): two in Follow up, one still
// waiting, and one that came back to the Inbox before the Follow up folder (the one-time move).
async function demoSeed(owner: string) {
  if (!isDemo()) return;
  const g = globalThis as unknown as { __smRemindSeed?: boolean };
  if (g.__smRemindSeed) return;
  g.__smRemindSeed = true;
  const { DEMO_REMINDERS } = await import("./demo.ts");
  for (const d of DEMO_REMINDERS) {
    await q(
      `insert into reminders (id, owner_email, account_email, thread_id, subject, recipients, since, remind_at, condition, auto, status, detail, returned_at, returned_to, cleared_at)
       values ($1, $2, $2, $3, $4, $5::jsonb, $6, $7, 'no_reply', true, $8, $9, $10, $11, null)
       on conflict (id) do update set since = excluded.since, remind_at = excluded.remind_at, status = excluded.status,
         returned_at = excluded.returned_at, detail = excluded.detail, returned_to = excluded.returned_to, cleared_at = null, updated_at = now()`,
      [d.id, owner, d.threadId, d.subject, JSON.stringify(d.recipients), new Date(d.since), new Date(d.at), d.status, d.status === "returned" ? (d.returnedTo === "followup" ? "Moved to Follow up" : "Auto reminder returned") : "", d.status === "returned" ? new Date(d.at) : null, d.returnedTo || "inbox"],
    );
  }
}
