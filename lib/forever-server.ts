import "server-only";
import { ownWordsOnly } from "./errors.ts";
import { q } from "./db.ts";
import { HttpError } from "./auth.ts";
import { log } from "./log.ts";
import { newId } from "./store.ts";
import { audit, ownerActor } from "./auditlog.ts";
import { mailboxFor, type MailProvider } from "./mail.ts";
import { asSystem, withAccount } from "./scope.ts";
import { DEFAULT_ACCOUNT } from "./tenancy.ts";
import type { Actor } from "./audit.ts";
import {
  CLAIM_DUE_RULES_SQL,
  CLAIM_RULE_SQL,
  COUNT_RULES_SQL,
  DELETE_MAX,
  FINISH_RULE_SQL,
  FORGET_SQL,
  LIST_RULES_SQL,
  MAX_RULES,
  REMOVE_RULE_SQL,
  RULE_DAILY_MAX,
  SAVE_RULE_SQL,
  SCAN_MAX,
  SLICE_MESSAGES,
  SWITCH_RULE_SQL,
  groupNamed,
  ruleFilter,
  toRule,
  type CleanupScan,
  type RetentionRule,
  type RuleInput,
} from "./forever.ts";

// Runs lib/forever.ts: Shred and Delete forever on conversations, Free up space by group, and the
// retention rules (saved by the owner, run by the daily `retention` task). Every deletion is the
// owner's: their session for the first three, their own saved rule for the last. Each one is one
// audit event (group "deletions": how, how many, never what).

const THREAD_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Shred (anywhere) or Delete forever (in Trash and Spam): these conversations, now, for good. Angel
// Mail's own rows about them go too (lib/forever.ts FORGET_SQL), so nothing of a shredded
// conversation stays behind in its database.
export async function deleteConversations(owner: string, box: MailProvider, rawIds: unknown, how: "shred" | "delete"): Promise<{ deleted: string[] }> {
  if (!Array.isArray(rawIds) || !rawIds.length) throw new HttpError(400, "Pick at least one conversation.");
  if (rawIds.length > DELETE_MAX) throw new HttpError(400, `Up to ${DELETE_MAX} conversations at a time.`);
  const ids = [...new Set(rawIds.map(String))];
  if (!ids.every((id) => THREAD_ID.test(id))) throw new HttpError(400, "That isn't a conversation.");
  const inbox = (await box.me()).email.toLowerCase();
  const res = await box.deleteThreadsForever(ids);
  await forget(owner, inbox, res.threads, res.messages);
  log.info("deleted forever", { how, conversations: res.threads.length });
  await audit({ owner, actor: ownerActor(), action: "mail.delete_forever", inbox, target: res.threads.length === 1 ? res.threads[0] : null, details: { how, deleted: res.threads.length } });
  return { deleted: res.threads };
}

async function forget(owner: string, inbox: string, threads: string[], messages: string[]) {
  if (!threads.length) return;
  for (const sql of FORGET_SQL) {
    await q(sql, [inbox, threads, owner, messages]).catch((e) => log.error("forget after delete", e));
  }
}

// One cleanup group: what it finds now, with sizes (the biggest first).
export async function scanGroup(box: MailProvider, groupId: unknown, max = 20): Promise<CleanupScan> {
  const g = groupNamed(groupId);
  if (!g) throw new HttpError(400, "Unknown group.");
  const r = await box.scanForCleanup(g.filter, Math.min(SCAN_MAX, Math.max(1, max)));
  const rows = [...r.rows].sort((a, b) => b.bytes - a.bytes || b.date - a.date);
  return { group: g.id, rows, count: r.count, bytes: rows.reduce((n, x) => n + x.bytes, 0), more: r.more };
}

// Everything in a group, a slice at a time (the page calls again while `more`): Empty Trash, Empty
// Spam, or a whole group of Free up space.
export async function deleteGroupSlice(owner: string, box: MailProvider, groupId: unknown, budgetMs = 20_000): Promise<{ deleted: number; more: boolean }> {
  const g = groupNamed(groupId);
  if (!g) throw new HttpError(400, "Unknown group.");
  const inbox = (await box.me()).email.toLowerCase();
  const r = await box.deleteMatchingForever(g.filter, SLICE_MESSAGES, budgetMs);
  log.info("deleted forever", { how: g.empty ? "empty" : "cleanup", group: g.id, emails: r.deleted, more: r.more });
  if (r.deleted) await audit({ owner, actor: ownerActor(), action: "mail.delete_forever", inbox, details: { how: g.empty ? "empty" : "cleanup", group: g.id, deleted: r.deleted, more: r.more } });
  return r;
}

// ---- Retention rules ----

type RuleRow = Parameters<typeof toRule>[0] & { owner_email: string; account_id?: string };

export async function listRules(owner: string, inbox: string): Promise<RetentionRule[]> {
  return (await q<RuleRow>(LIST_RULES_SQL, [owner, inbox.toLowerCase()])).map(toRule);
}

export async function saveRule(owner: string, inbox: string, rule: RuleInput, enabled = true): Promise<RetentionRule> {
  const existing = (await q<{ n: number }>(COUNT_RULES_SQL, [owner]))[0]?.n || 0;
  const mine = await listRules(owner, inbox);
  if (existing >= MAX_RULES && !mine.some((r) => r.kind === rule.kind && r.value === rule.value)) throw new HttpError(400, `Up to ${MAX_RULES} rules.`);
  const [row] = await q<RuleRow>(SAVE_RULE_SQL, [`rr_${newId(9)}`, owner, inbox.toLowerCase(), rule.kind, rule.value, rule.days, enabled]);
  await audit({ owner, actor: ownerActor(), action: "retention.save", inbox, target: row.id, details: { rule: rule.kind, days: rule.days, on: enabled } });
  return toRule(row);
}

export async function switchRule(owner: string, id: string, on: boolean): Promise<RetentionRule> {
  const [row] = await q<RuleRow>(SWITCH_RULE_SQL, [id, owner, on]);
  if (!row) throw new HttpError(404, "No such rule.");
  await audit({ owner, actor: ownerActor(), action: "retention.switch", inbox: row.account_email, target: id, details: { on } });
  return toRule(row);
}

export async function removeRule(owner: string, id: string): Promise<void> {
  const [row] = await q<RuleRow>(REMOVE_RULE_SQL, [id, owner]);
  if (!row) throw new HttpError(404, "No such rule.");
  await audit({ owner, actor: ownerActor(), action: "retention.remove", inbox: row.account_email, target: id, details: { rule: row.kind as RuleInput["kind"] } });
}

// What a rule would delete now (the page shows it before the rule is saved).
export async function previewRule(box: MailProvider, rule: RuleInput): Promise<CleanupScan> {
  const r = await box.scanForCleanup(ruleFilter(rule), 20);
  return { group: "rule", rows: r.rows, count: r.count, bytes: r.rows.reduce((n, x) => n + x.bytes, 0), more: r.more };
}

// Run now: the owner's own rule, at once (a double click runs it once).
export async function runRuleNow(owner: string, id: string): Promise<{ deleted: number; more: boolean }> {
  const [row] = await q<RuleRow>(CLAIM_RULE_SQL, [id, owner]);
  if (!row) throw new HttpError(409, "This rule is off, or it ran less than a minute ago.");
  const { deleted, more } = await runRule(row, ownerActor(), 40_000);
  return { deleted, more };
}

async function runRule(row: RuleRow, actor: Actor, budgetMs: number): Promise<{ deleted: number; more: boolean; failed?: boolean }> {
  const rule = toRule(row);
  try {
    // The inbox must still be one of the owner's (an inbox unlinked since is refused here).
    const box = await mailboxFor(row.owner_email, rule.inbox);
    const r = await box.deleteMatchingForever(ruleFilter(rule), RULE_DAILY_MAX, budgetMs);
    await q(FINISH_RULE_SQL, [rule.id, r.deleted, null]);
    log.info("retention rule ran", { rule: rule.id, kind: rule.kind, emails: r.deleted, more: r.more });
    if (r.deleted) await audit({ owner: row.owner_email, actor, action: "mail.delete_forever", inbox: rule.inbox, target: rule.id, details: { how: "rule", rule: rule.kind, days: rule.days, deleted: r.deleted, more: r.more } });
    return r;
  } catch (e) {
    const msg = ownWordsOnly(e).slice(0, 300);
    log.warn("retention rule failed", { rule: rule.id, status: e instanceof HttpError ? e.status : undefined });
    await q(FINISH_RULE_SQL, [rule.id, 0, msg]).catch(() => undefined);
    if (actor.kind === "owner") throw e;
    return { deleted: 0, more: false, failed: true };
  }
}

// The daily `retention` task (lib/schedule.ts): every rule that is on and due, each in its own account.
export async function runDueRules(budgetMs = 240_000): Promise<{ rules: number; deleted: number; failed: number }> {
  return asSystem("retention", async () => {
    const until = Date.now() + budgetMs;
    const out = { rules: 0, deleted: 0, failed: 0 };
    while (Date.now() < until) {
      const claimed = await q<RuleRow>(CLAIM_DUE_RULES_SQL, [25]);
      for (const row of claimed) {
        const left = Math.max(5_000, Math.min(45_000, until - Date.now()));
        const r = await withAccount(row.account_id || DEFAULT_ACCOUNT, () => runRule(row, { kind: "system", id: "retention" }, left));
        out.rules++;
        out.deleted += r.deleted;
        if (r.failed) out.failed++;
      }
      if (claimed.length < 25) break;
    }
    return out;
  });
}
