import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import {
  CLAIM_DUE_RULES_SQL,
  CLAIM_RULE_SQL,
  CLEANUP_GROUPS,
  FINISH_RULE_SQL,
  FORGET_SQL,
  LIST_RULES_SQL,
  REMOVE_RULE_SQL,
  SAVE_RULE_SQL,
  SWITCH_RULE_SQL,
  cleanRule,
  cleanSender,
  confirmed,
  daysText,
  deletedText,
  filterProblem,
  filterQuery,
  formatBytes,
  isCodeSubject,
  matchesFilter,
  ruleFilter,
  ruleText,
  shredWarning,
  toRule,
  type FilterMsg,
  type MailFilter,
} from "../lib/forever.ts";
import { AUDIT_ACTIONS, cleanEvent } from "../lib/audit.ts";
import { PROPOSAL_ACTIONS } from "../lib/propose.ts";

const DAY = 86_400_000;
const now = Date.UTC(2026, 10, 17, 12);
const msg = (over: Partial<FilterMsg> = {}): FilterMsg => ({ from: "deals@shop.example", subject: "Spring sale", date: now - 400 * DAY, labels: ["CATEGORY_PROMOTIONS"], bytes: 20_000, hasAttachment: false, fromMe: false, ...over });

test("every cleanup group is a search this file builds, leaving starred mail and drafts alone outside Trash and Spam", () => {
  const q = Object.fromEntries(CLEANUP_GROUPS.map((g) => [g.id, filterQuery(g.filter)]));
  assert.deepEqual(q.trash, { q: "in:trash", includeSpamTrash: true });
  assert.deepEqual(q.spam, { q: "in:spam", includeSpamTrash: true });
  assert.equal(q.large.q, "larger:10M -is:starred -in:drafts -in:chats");
  assert.equal(q.files.q, "has:attachment larger:2M older_than:730d -is:starred -in:drafts -in:chats");
  assert.equal(q.promotions.q, "category:promotions older_than:365d -is:starred -in:drafts -in:chats");
  assert.match(q.codes.q, /^subject:\("verification code" OR .*"2-step verification"\) older_than:7d -is:starred/);
  for (const g of CLEANUP_GROUPS) assert.equal(filterProblem(g.filter), null, g.id);
});

test("a deletion can't be everything, can't take text through a field, and can't name a system label", () => {
  assert.match(filterProblem({ olderThanDays: 30 })!, /needs a sender/);
  assert.match(filterProblem({})!, /needs a sender/);
  assert.match(filterProblem({ from: "a@b.example) OR (in:anywhere" })!, /address or a domain/);
  assert.match(filterProblem({ from: "x@shop.example older_than:1d OR is:starred" })!, /address or a domain/);
  assert.match(filterProblem({ label: "INBOX" })!, /can't be used/);
  assert.match(filterProblem({ label: 'x" OR "y' })!, /can't be used/);
  assert.match(filterProblem({ largerMb: 0 })!, /Size/);
  assert.match(filterProblem({ from: "a@b.example", olderThanDays: 0.5 })!, /Age/);
  assert.match(filterProblem({ in: "inbox" as never })!, /Only Trash and Spam/);
  assert.throws(() => filterQuery({ olderThanDays: 3 }), /needs a sender/);
  // Rules keep the owner's own sent mail too.
  assert.equal(filterQuery(ruleFilter({ kind: "sender", value: "shop.example", days: 90 })).q, "from:(shop.example) older_than:90d -is:starred -in:drafts -in:chats -from:me");
  assert.equal(filterQuery(ruleFilter({ kind: "label", value: "Receipts/2024 Taxes", days: 365 })).q, "label:receipts-2024-taxes older_than:365d -is:starred -in:drafts -in:chats -from:me");
});

test("cleanRule takes an address or a domain, a label, a category or codes, with an age", () => {
  assert.deepEqual(cleanRule({ kind: "sender", value: " @News.Shop.Example ", days: 30 }), { kind: "sender", value: "news.shop.example", days: 30 });
  assert.deepEqual(cleanRule({ kind: "sender", value: "Deals@Shop.Example", days: 7 }), { kind: "sender", value: "deals@shop.example", days: 7 });
  assert.deepEqual(cleanRule({ kind: "codes", value: "ignored", days: 1 }), { kind: "codes", value: "", days: 1 });
  assert.deepEqual(cleanRule({ kind: "category", value: "social", days: 180 }), { kind: "category", value: "social", days: 180 });
  assert.equal(typeof cleanRule({ kind: "sender", value: "everyone", days: 30 }), "string");
  assert.equal(typeof cleanRule({ kind: "label", value: "Sent", days: 30 }), "string");
  assert.equal(typeof cleanRule({ kind: "category", value: "primary", days: 30 }), "string");
  assert.equal(typeof cleanRule({ kind: "sender", value: "a@b.example", days: 0 }), "string");
  assert.equal(typeof cleanRule({ kind: "everything", value: "", days: 30 }), "string");
  assert.equal(cleanSender("not an address"), null);
});

test("the demo's matcher follows the same rules as the search", () => {
  const promo: MailFilter = { category: "promotions", olderThanDays: 365 };
  assert.equal(matchesFilter(msg(), promo, now), true);
  assert.equal(matchesFilter(msg({ date: now - 30 * DAY }), promo, now), false, "too new");
  assert.equal(matchesFilter(msg({ labels: ["CATEGORY_PROMOTIONS", "STARRED"] }), promo, now), false, "starred stays");
  assert.equal(matchesFilter(msg({ labels: ["CATEGORY_PROMOTIONS", "TRASH"] }), promo, now), false, "Trash only when asked");
  assert.equal(matchesFilter(msg({ labels: ["TRASH", "STARRED"] }), { in: "trash" }, now), true, "Empty Trash takes everything in it");
  assert.equal(matchesFilter(msg({ labels: ["INBOX"] }), { in: "trash" }, now), false);
  const domain = ruleFilter({ kind: "sender", value: "shop.example", days: 90 });
  assert.equal(matchesFilter(msg({ from: "news@mail.shop.example" }), domain, now), true, "a subdomain counts");
  assert.equal(matchesFilter(msg({ from: "news@notshop.example" }), domain, now), false);
  assert.equal(matchesFilter(msg({ fromMe: true }), domain, now), false, "rules leave sent mail");
  assert.equal(matchesFilter(msg({ bytes: 11 * 1024 * 1024 }), { largerMb: 10 }, now), true);
  assert.equal(matchesFilter(msg(), { olderThanDays: 30 }, now), false, "a filter that fails its check matches nothing");
});

test("codes are found by phrase, not by any word 'code'", () => {
  for (const s of ["Your verification code is 482913", "Sign-in code for the portal", "Your one-time passcode", "2-Step Verification code", "Login code: 1234"]) assert.ok(isCodeSubject(s), s);
  for (const s of ["Re: code review", "Dress code for Friday", "Promo code inside: 20% off", "Verification of your address"]) assert.ok(!isCodeSubject(s), s);
});

test("the words", () => {
  assert.equal(ruleText({ kind: "sender", value: "shop.example", days: 90 }), "Mail from anyone at shop.example, once it's 3 months old");
  assert.equal(ruleText({ kind: "codes", value: "", days: 1 }), "Sign-in and verification codes, once it's a day old");
  assert.equal(daysText(730), "2 years");
  assert.equal(daysText(7), "a week");
  assert.equal(deletedText("shred", 1), "Shredded. It's gone from Gmail for good.");
  assert.equal(deletedText("empty", 1204), "Deleted 1,204 emails forever.");
  assert.equal(formatBytes(31 * 1024 * 1024), "31 MB");
  assert.equal(formatBytes(1536), "2 KB");
  assert.match(shredWarning(1, false).body, /skips Trash/);
  assert.equal(shredWarning(1, true).button, "Delete forever");
  assert.ok(confirmed(" Delete ") && !confirmed("yes") && !confirmed(true));
});

test("agents can't delete forever: no proposal action, no MCP tool, and the route is session-only", () => {
  assert.ok(!PROPOSAL_ACTIONS.some((a: string) => /forever|shred|delete/.test(a)));
  const agent = readFileSync(new URL("../lib/agent.ts", import.meta.url), "utf8");
  assert.ok(!/forever|deleteThreads|deleteMatching|scanForCleanup/i.test(agent));
  for (const r of ["forever", "cleanup", "retention"]) {
    const src = readFileSync(new URL(`../app/api/${r}/route.ts`, import.meta.url), "utf8");
    assert.ok(src.includes("requireEmail()"), r);
    assert.ok(!/tokenOwner|bearer/i.test(src), r);
  }
  // Each deletion is one audit event that says how and how many, never what.
  assert.ok(AUDIT_ACTIONS.deletions.includes("mail.delete_forever"));
  const row = cleanEvent({ owner: "alex@example.com", actor: { kind: "owner" }, action: "mail.delete_forever", details: { how: "shred", deleted: 1, subject: "Your code is 123" } })!;
  assert.deepEqual(row.details, { how: "shred", deleted: 1 });
});

async function db() {
  const pg = new PGlite();
  await migrate(pg);
  const run = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
  return { run };
}

test("retention rules: saved rules wait 20 hours, each due rule is claimed once, Run now once a minute", async () => {
  const { run } = await db();
  const [saved] = await run(SAVE_RULE_SQL, ["r1", "alex", "alex@example.com", "sender", "shop.example", 90, true]);
  const rule = toRule(saved as never);
  assert.ok(rule.nextRunAt > Date.now() + 19 * 3600_000, "first run waits");
  assert.equal((await run(CLAIM_DUE_RULES_SQL, [25])).length, 0);
  // Saving the same rule with other days keeps one row, and starts the wait again.
  await run(SAVE_RULE_SQL, ["r2", "alex", "alex@example.com", "sender", "shop.example", 30, true]);
  assert.deepEqual((await run<{ id: string; days: number }>(LIST_RULES_SQL, ["alex", "alex@example.com"])).map((r) => [r.id, r.days]), [["r1", 30]]);
  await run("update retention_rules set next_run_at = now() - interval '1 minute'");
  const [a, b] = await Promise.all([run(CLAIM_DUE_RULES_SQL, [25]), run(CLAIM_DUE_RULES_SQL, [25])]);
  assert.equal(a.length + b.length, 1, "claimed once");
  assert.equal((await run(CLAIM_DUE_RULES_SQL, [25])).length, 0, "not again today");
  await run(FINISH_RULE_SQL, ["r1", 40, null]);
  await run(FINISH_RULE_SQL, ["r1", 2, null]);
  const [after] = await run<{ last_deleted: number; total_deleted: string }>("select last_deleted, total_deleted from retention_rules where id = 'r1'");
  assert.deepEqual([after.last_deleted, Number(after.total_deleted)], [2, 42]);
  // Run now: not within a minute of the last run, and not someone else's rule.
  assert.equal((await run(CLAIM_RULE_SQL, ["r1", "alex"])).length, 0);
  await run("update retention_rules set last_run_at = now() - interval '2 minutes'");
  assert.equal((await run(CLAIM_RULE_SQL, ["r1", "mallory"])).length, 0);
  assert.equal((await run(CLAIM_RULE_SQL, ["r1", "alex"])).length, 1);
  // Off, then on again: the wait starts over.
  await run(SWITCH_RULE_SQL, ["r1", "alex", false]);
  await run("update retention_rules set next_run_at = now() - interval '1 minute'");
  assert.equal((await run(CLAIM_DUE_RULES_SQL, [25])).length, 0, "off rules don't run");
  const [on] = await run(SWITCH_RULE_SQL, ["r1", "alex", true]);
  assert.ok(toRule(on as never).nextRunAt > Date.now() + 19 * 3600_000);
  assert.equal((await run(REMOVE_RULE_SQL, ["r1", "mallory"])).length, 0);
  assert.equal((await run(REMOVE_RULE_SQL, ["r1", "alex"])).length, 1);
});

test("shred forgets the conversation's rows in this inbox only", async () => {
  const { run } = await db();
  for (const [inbox, thread] of [
    ["alex@example.com", "t1"],
    ["alex@example.com", "t2"],
    ["other@example.com", "t1"],
  ]) {
    await run("insert into reminders (id, owner_email, account_email, thread_id) values ($1, 'alex', $2, $3)", [`${inbox}-${thread}`, inbox, thread]);
    await run("insert into mail_actions (id, owner_email, account_email, thread_id, action, source) values ($1, 'alex', $2, $3, 'done', 'app')", [`${inbox}-${thread}`, inbox, thread]);
    await run("insert into tracked_messages (id, gmail_thread_id, account_email, subject) values ($1, $2, $3, 'Your code')", [`${inbox}-${thread}`, thread, inbox]);
  }
  await run("insert into sent_vectors (owner_email, account_email, message_id, model, dims, vec, sent_at) values ('alex', 'alex@example.com', 'm1', 'x', 1, 'AAAA', now())");
  for (const sql of FORGET_SQL) await run(sql, ["alex@example.com", ["t1"], "alex", ["m1"]]);
  for (const table of ["reminders", "mail_actions", "tracked_messages"]) {
    const ids = (await run<{ id: string }>(`select id from ${table} order by id`)).map((r) => r.id);
    assert.deepEqual(ids, ["alex@example.com-t2", "other@example.com-t1"], table);
  }
  assert.equal((await run("select * from sent_vectors")).length, 0);
});
