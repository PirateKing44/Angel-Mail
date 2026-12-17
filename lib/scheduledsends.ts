import "server-only";
import { ownWordsOnly } from "./errors.ts";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { newId } from "./store.ts";
import { htmlToText } from "./mime.ts";
import { saveAsDraft } from "./savedraft.ts";
import { performSend } from "./sendmail.ts";
import { scheduledIn, scheduledOut } from "./stored.ts";
import { withAccount } from "./scope.ts";
import { DEFAULT_ACCOUNT } from "./tenancy.ts";
import { audit, ownerActor } from "./auditlog.ts";
import { log } from "./log.ts";
import { claimScheduledItem, failStuckItem, getPending, scheduleItem, settleScheduledItem, unscheduleItem } from "./pending.ts";
import { agentName, queueStatus } from "./queue.ts";
import {
  CANCEL_SQL,
  CLAIM_DUE_SQL,
  COUNT_SQL,
  FINISH_SQL,
  FOR_DRAFTS_SQL,
  INSERT_SQL,
  LIST_SQL,
  PURGE_SQL,
  REPLACE_SQL,
  STUCK_NOTE,
  STUCK_SQL,
  sendTimeProblem,
  type ScheduleStatus,
  type ScheduledInfo,
} from "./sendlater.ts";
import type { AgentTag, OutgoingMail, ThreadSummary } from "./types.ts";

// Send later (roadmap UI.14; the pure parts and the table are lib/sendlater.ts). The email waits as a
// Gmail draft plus one sealed row; at its time it goes through performSend as the owner.

type Row = {
  id: string;
  owner_email: string;
  account_email: string;
  account_id?: string;
  draft_id: string | null;
  thread_id: string | null;
  send_at: string | Date;
  payload: unknown;
  status: ScheduleStatus;
  error: string | null;
  sent_thread_id: string | null;
  review_id?: string | null;
};

// `review`: the Agent drafts item this email is, when the owner scheduled an agent's draft.
// `agent`: its chip on a Scheduled row (listScheduled), so opening it gives the review banner back.
export type Scheduled = ScheduledInfo & { owner: string; account: string; draftId: string | null; threadId: string | null; mail: OutgoingMail; review: string | null; agent?: AgentTag };

const ms = (v: string | Date) => new Date(v).getTime();

function toScheduled(r: Row): Scheduled {
  const open = scheduledOut<OutgoingMail>(r);
  return {
    id: r.id,
    at: ms(r.send_at),
    status: r.status,
    ...(open.error ? { error: open.error } : {}),
    owner: r.owner_email,
    account: r.account_email,
    draftId: r.draft_id,
    threadId: r.thread_id,
    mail: open.mail,
    review: r.review_id || null,
  };
}

export const infoOf = (s: Scheduled): ScheduledInfo => ({ id: s.id, at: s.at, status: s.status, ...(s.error ? { error: s.error } : {}) });

// Schedules an email: saved as a Gmail draft first (Gmail then holds its files), then one row. The
// same draft scheduled again replaces the earlier time. `via`: the web or Mac composer, or the iPhone.
// `review`: an agent's draft from Agent drafts, which this decides (the owner's session only; agents
// have no way to schedule).
export async function scheduleSend(owner: string, box: MailProvider, mail: OutgoingMail, at: number, via: "web" | "iphone" = "web", review?: string): Promise<Scheduled> {
  const problem = sendTimeProblem(at, Date.now());
  if (problem) throw new HttpError(400, problem);
  if (!mail.to.length && !mail.cc.length && !mail.bcc.length) throw new HttpError(400, "Add a recipient");
  const account = (await box.me()).email;
  if (review) {
    const item = await getPending(owner, review);
    if (!item || item.account !== account) throw new HttpError(404, "That agent draft is gone");
    if (!["pending", "returned", "scheduled"].includes(item.status)) throw new HttpError(409, `This draft was already ${queueStatus(item.status)}; nothing scheduled.`);
  }
  const saved = await saveAsDraft(box, owner, mail);
  // What goes out at the time: this email, sent through the draft that now holds its files.
  const stored: OutgoingMail = { ...mail, draftId: saved.draftId, attachments: mail.attachments?.length ? saved.attachments : mail.attachments };
  const id = newId();
  // The agent's item is decided first (one conditional update), so it can't also be sent, revised or
  // discarded meanwhile; if the row can't be written it waits in Agent drafts again.
  if (review && !(await scheduleItem(owner, review, { id, at }, saved.draftId))) throw new HttpError(409, "This draft was decided meanwhile; nothing scheduled.");
  const rows = await q<Row>(INSERT_SQL, [id, owner, account, saved.draftId, mail.threadId || saved.threadId || null, at, scheduledIn.mail(stored), review || null]).catch(async (e) => {
    if (review) await unscheduleItem(owner, review).catch(() => undefined);
    throw e;
  });
  const row = rows[0];
  await q(REPLACE_SQL, [owner, account, saved.draftId, id]);
  await audit({
    owner,
    actor: ownerActor(),
    action: "send.schedule",
    inbox: account,
    target: id,
    details: { recipients: mail.to.length + mail.cc.length + mail.bcc.length, files: mail.attachments?.length ?? 0, tracked: mail.track, via },
  });
  return toScheduled(row);
}

// Takes one off the schedule; the email stays in Drafts. Null when it already started going out (or is
// gone). `via` "edit": the owner opened it to change it (closing it schedules it again).
export async function cancelScheduled(owner: string, id: string, via: "web" | "iphone" | "edit" = "web"): Promise<Scheduled | null> {
  const [row] = await q<Row>(CANCEL_SQL, [owner, id]);
  if (!row) return null;
  // An agent's draft waits in Agent drafts again.
  if (row.review_id) await unscheduleItem(owner, row.review_id);
  await audit({ owner, actor: ownerActor(), action: "send.unschedule", inbox: row.account_email, target: id, details: { via } });
  return toScheduled(row);
}

export async function getScheduled(owner: string, id: string): Promise<Scheduled | null> {
  const [row] = await q<Row>("select * from scheduled_sends where owner_email = $1 and id = $2", [owner, id]);
  return row ? toScheduled(row) : null;
}

export async function listScheduled(owner: string, account: string): Promise<Scheduled[]> {
  const list = (await q<Row>(LIST_SQL, [owner, account])).map(toScheduled);
  // Agents' drafts still scheduled carry their agent's chip.
  const ids = list.flatMap((s) => (s.review ? [s.review] : []));
  if (!ids.length) return list;
  const items = await q<{ id: string; requested_by: string; kind: AgentTag["kind"] }>(
    "select id, requested_by, kind from pending_sends where owner_email = $1 and id = any($2::text[]) and status = 'scheduled'",
    [owner, ids],
  );
  const tags = new Map(items.map((r) => [r.id, { reviewId: r.id, name: agentName(r.requested_by), kind: r.kind } satisfies AgentTag]));
  return list.map((s) => (s.review && tags.has(s.review) ? { ...s, agent: tags.get(s.review) } : s));
}

export async function scheduledCount(owner: string, account: string): Promise<number> {
  const [r] = await q<{ n: number }>(COUNT_SQL, [owner, account]);
  return r?.n ?? 0;
}

// The Scheduled folder's rows: built from the stored email, no Gmail call. Opening one opens its draft.
export function rowOf(s: Scheduled): ThreadSummary {
  const m = s.mail;
  const text = htmlToText(m.html || "").replace(/\s+/g, " ").trim();
  return {
    id: s.threadId || `scheduled-${s.id}`,
    subject: m.subject || "(no subject)",
    snippet: text.slice(0, 160),
    participants: [...m.to, ...m.cc, ...m.bcc],
    date: s.at,
    unread: false,
    starred: false,
    inInbox: false,
    messageCount: 1,
    hasAttachment: !!m.attachments?.some((f) => !f.inline),
    draftId: s.draftId || undefined,
    lastFromMe: true,
    scheduled: infoOf(s),
    ...(s.agent ? { agent: s.agent } : {}),
  };
}

// Drafts on a Drafts page that are scheduled, by draft id.
export async function scheduledForDrafts(owner: string, account: string, draftIds: string[]): Promise<Record<string, ScheduledInfo>> {
  if (!draftIds.length) return {};
  const rows = (await q<Row>(FOR_DRAFTS_SQL, [owner, account, draftIds])).map(toScheduled);
  return Object.fromEntries(rows.filter((s) => s.draftId).map((s) => [s.draftId!, infoOf(s)]));
}

export type DueResult = { sent: number; failed: number; stuck: number };

// Sends what is due: for one owner (the Inbox loading) or everyone (the task). Each claimed row is sent
// once, in its own account, as its owner. A failure is kept with its reason for the Scheduled folder;
// nothing is retried by itself (an unclear failure might have delivered).
export async function runDueSends(opts: { owner?: string; limit?: number } = {}): Promise<DueResult> {
  const out: DueResult = { sent: 0, failed: 0, stuck: 0 };
  const stuck = await q<{ id: string; owner_email: string; review_id: string | null }>(STUCK_SQL, [scheduledIn.error(STUCK_NOTE)]);
  out.stuck = stuck.length;
  for (const r of stuck) if (r.review_id) await failStuckItem(r.owner_email, r.review_id, STUCK_NOTE).catch((e) => log.error("scheduled stuck item", e));
  const claimed = await q<Row>(CLAIM_DUE_SQL, [Math.min(50, opts.limit || 20), opts.owner || ""]);
  for (const row of claimed) {
    const ok = await withAccount(row.account_id || DEFAULT_ACCOUNT, () => sendOne(row));
    if (ok) out.sent++;
    else out.failed++;
  }
  if (!opts.owner) await q(PURGE_SQL).catch((e) => log.error("scheduled purge", e));
  return out;
}

async function sendOne(row: Row): Promise<boolean> {
  const s = toScheduled(row);
  const fail = async (why: string) => {
    log.warn("scheduled send failed", { id: s.id });
    await q(FINISH_SQL, [s.id, "failed", scheduledIn.error(why), null]);
    return false;
  };
  // An agent's draft goes only while its Agent drafts item is still scheduled, claimed once here; it
  // ends as sent or failed with the row.
  const item = s.review ? await claimScheduledItem(s.owner, s.review) : null;
  if (s.review && !item) {
    await q(FINISH_SQL, [s.id, "cancelled", scheduledIn.error("Its agent draft was decided another way, so it wasn't sent"), null]);
    log.info("scheduled send skipped: item decided", { id: s.id });
    return false;
  }
  let settled = !item;
  try {
    // The inbox must still be the owner's (an inbox unlinked meanwhile is refused here).
    const box = await mailboxFor(s.owner, s.account);
    // Its draft must still be there: one sent from Gmail meanwhile must not go a second time, and one
    // deleted (in Gmail, or discarded in Drafts) was taken back. Either way it is off the schedule.
    if (s.draftId) {
      const there = await box.getDraft(s.draftId).then(
        () => true,
        (e: unknown) => (gone(e) ? false : Promise.reject(e)),
      );
      if (!there) {
        await q(FINISH_SQL, [s.id, "cancelled", scheduledIn.error("Its draft was sent or deleted elsewhere, so it wasn't sent again"), null]);
        if (item) await settleScheduledItem(s.owner, item, { box, gone: true });
        settled = true;
        log.info("scheduled send skipped: draft gone", { id: s.id });
        return false;
      }
    }
    const res = await performSend(box, s.mail, s.owner, { actor: ownerActor(), via: "scheduled", ...(item ? { review: item.id } : {}) });
    // The agent's item records what went and what the owner changed, as a Send from Agent drafts does.
    settled = true;
    if (item) await settleScheduledItem(s.owner, item, { box, sent: s.mail, out: res }).catch((e) => log.error("scheduled item settle", e));
    if (!res.delivered.length) return fail(`Not sent: ${res.failed.map((f) => `${f.rcpt} (${f.error})`).join("; ") || "no recipient took it"}`);
    await q(FINISH_SQL, [s.id, "sent", res.failed.length ? scheduledIn.error(`Not delivered to ${res.failed.map((f) => f.rcpt).join(", ")}`) : null, res.threadId || null]);
    log.info("scheduled send", { id: s.id, delivered: res.delivered.length, failed: res.failed.length, agent: !!item });
    return true;
  } catch (e) {
    const msg = ownWordsOnly(e);
    const why = gone(e) ? "Its draft or one of its files was deleted, so it wasn't sent" : msg.slice(0, 300);
    if (item && !settled) await settleScheduledItem(s.owner, item, { error: new Error(why) }).catch(() => undefined);
    return fail(why);
  }
}

// Gmail's "not found" (a draft or a file that no longer exists), as lib/gmail.ts and the demo report it.
function gone(e: unknown): boolean {
  if (e instanceof HttpError && (e.status === 404 || e.status === 410)) return true;
  return /\b(404|410)\b|not found|no longer in the mailbox/i.test(e instanceof Error ? e.message : String(e));
}

// When the Inbox loads: this owner's due sends go now (at most once every 20 s per owner), so a server
// without a per-minute task (the demo, a laptop asleep) still sends on time while the app is open.
export async function sendDueSoon(owner: string): Promise<DueResult | null> {
  const g = globalThis as unknown as { __smSendLater?: Map<string, number> };
  const last = (g.__smSendLater ??= new Map());
  if (Date.now() - (last.get(owner) || 0) < 20_000) return null;
  last.set(owner, Date.now());
  return runDueSends({ owner, limit: 10 });
}
