import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  ADD_HABITS_SQL,
  CLAIM_STUDY_SQL,
  COVERED_BY,
  HABITS_SCHEMA,
  LOG_ACTION_SQL,
  MAX_REPLY_SAMPLES,
  MOVE_HISTORY_SQL,
  cleanPersona,
  factsJson,
  habitGroups,
  historyActions,
  median,
  pageFacts,
  signatureAbout,
  threadFacts,
  type StudyMessage,
  type StudyThread,
} from "../lib/habits.ts";

const H = 3600_000;
const D = 24 * H;
const NOW = Date.UTC(2026, 9, 28, 12);
const ME = new Set(["me@x.com", "me@work.com"]);
const m = (over: Partial<StudyMessage>): StudyMessage => ({ date: NOW - D, fromMe: false, from: "ann@client.com", fromName: "Ann", to: ["me@x.com"], unread: false, listId: "", unsubscribable: false, ...over });
const t = (messages: StudyMessage[], over: Partial<StudyThread> = {}): StudyThread => ({ id: "t1", inInbox: true, starred: false, labelled: false, messages, ...over });

test("a conversation: what came in, what was opened, who was answered and how fast", () => {
  const f = threadFacts(
    t([
      m({ date: NOW - 10 * H }),
      m({ date: NOW - 9 * H, fromMe: true, from: "me@x.com", to: ["ann@client.com", "bob@client.com"] }),
      m({ date: NOW - 5 * H, unread: true }),
    ]),
    ME,
    NOW,
  );
  const ann = f.get("ann@client.com")!;
  assert.equal(ann.received, 2);
  assert.equal(ann.opened, 1);
  assert.equal(ann.threads, 1);
  assert.equal(ann.repliedThreads, 1);
  assert.deepEqual(ann.replyMs, [H], "answered an hour after her message");
  assert.equal(ann.sentTo, 1);
  assert.equal(ann.domain, "client.com");
  assert.equal(ann.name, "Ann");
  const bob = f.get("bob@client.com")!;
  assert.equal(bob.sentTo, 1, "copied on the reply");
  assert.equal(bob.threads, 0, "never wrote, so no conversation of his");
  assert.ok(!f.has("me@x.com"), "the owner is never someone else");
});

test("the owner's other inboxes count as the owner; replies go to the latest person who wrote", () => {
  const f = threadFacts(
    t([
      m({ date: NOW - 10 * H, from: "ann@client.com" }),
      m({ date: NOW - 8 * H, from: "cat@client.com", fromName: "Cat" }),
      m({ date: NOW - 6 * H, fromMe: false, from: "me@work.com", to: ["cat@client.com"] }),
    ]),
    ME,
    NOW,
  );
  assert.equal(f.get("cat@client.com")!.repliedThreads, 1);
  assert.deepEqual(f.get("cat@client.com")!.replyMs, [2 * H]);
  assert.equal(f.get("ann@client.com")!.repliedThreads, 0);
  assert.ok(!f.has("me@work.com"));
});

test("chasing: writing again with no answer between, and conversations left waiting over 3 days", () => {
  const f = threadFacts(
    t([
      m({ date: NOW - 9 * D, fromMe: true, from: "me@x.com", to: ["dan@prospect.com"] }),
      m({ date: NOW - 5 * D, fromMe: true, from: "me@x.com", to: ["dan@prospect.com"] }),
    ]),
    ME,
    NOW,
  );
  const dan = f.get("dan@prospect.com")!;
  assert.equal(dan.sentTo, 2);
  assert.equal(dan.nudges, 1, "the second one is a follow-up");
  assert.equal(dan.unanswered, 1, "still no answer after 5 days");
  const fresh = threadFacts(t([m({ date: NOW - D, fromMe: true, from: "me@x.com", to: ["dan@prospect.com"] })]), ME, NOW);
  assert.equal(fresh.get("dan@prospect.com")!.unanswered, 0, "a day is not yet waiting");
});

test("newsletters: unread and archived, with their list and unsubscribe; starred and labelled conversations", () => {
  const news = (date: number) => m({ date, from: "news@shop.com", fromName: "Shop", unread: true, listId: "<deals.shop.com>", unsubscribable: true });
  const rows = pageFacts(
    [
      t([news(NOW - D)], { id: "a", inInbox: false }),
      t([news(NOW - 2 * D)], { id: "b", inInbox: false }),
      t([news(NOW - 3 * D)], { id: "c", inInbox: true }),
      t([m({ from: "vip@client.com" })], { id: "d", starred: true, labelled: true }),
    ],
    ME,
    NOW,
  );
  const shop = rows.find((r) => r.email === "news@shop.com")!;
  assert.equal(shop.received, 3);
  assert.equal(shop.opened, 0);
  assert.equal(shop.threads, 3);
  assert.equal(shop.archivedUnread, 2, "the one still in the Inbox isn't archived");
  assert.equal(shop.listId, "<deals.shop.com>");
  assert.equal(shop.unsubscribable, true);
  assert.equal(shop.lastAt, NOW - D);
  const vip = rows.find((r) => r.email === "vip@client.com")!;
  assert.equal(vip.starredThreads, 1);
  assert.equal(vip.labelledThreads, 1);
});

test("the page's groups: who you answer, who you don't read, who you chase, who you write to", () => {
  const conv = (id: string, from: string, answered: boolean, opened = true): StudyThread =>
    t(
      [
        m({ date: NOW - 10 * H, from, unread: !opened }),
        ...(answered ? [m({ date: NOW - 8 * H, fromMe: true, from: "me@x.com", to: [from] })] : []),
      ],
      { id, inInbox: answered },
    );
  const rows = pageFacts(
    [
      conv("1", "ann@client.com", true),
      conv("2", "ann@client.com", true),
      conv("3", "ann@client.com", false),
      ...[4, 5, 6, 7].map((i) => conv(String(i), "news@shop.com", false, false)),
      t([m({ date: NOW - 9 * D, fromMe: true, from: "me@x.com", to: ["dan@prospect.com"] }), m({ date: NOW - 6 * D, fromMe: true, from: "me@x.com", to: ["dan@prospect.com"] })], { id: "8" }),
    ],
    ME,
    NOW,
  );
  const g = habitGroups(rows, 8);
  assert.deepEqual(g.youAnswer.map((p) => p.email), ["ann@client.com"]);
  assert.equal(g.youAnswer[0].medianReplyMs, 2 * H);
  assert.deepEqual(g.youDontRead.map((p) => p.email), ["news@shop.com"]);
  assert.deepEqual(g.youChase.map((p) => p.email), ["dan@prospect.com"]);
  assert.equal(g.youChase[0].chased, 2);
  assert.deepEqual(g.youWriteTo.map((p) => p.email).sort(), ["ann@client.com", "dan@prospect.com"]);
  assert.equal(g.totals.threads, 8);
  assert.equal(g.totals.received, 7);
  assert.equal(g.totals.people, 2);
  assert.equal(g.totals.openedShare, 3 / 7);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
});

test("Gmail history as actions: one per conversation and kind; Trash and Spam aren't Done", () => {
  const msg = (threadId: string, labelIds: string[] = []) => ({ id: `${threadId}-m`, threadId, labelIds });
  const actions = historyActions([
    { labelsRemoved: [{ message: msg("a"), labelIds: ["INBOX", "UNREAD"] }] },
    { labelsRemoved: [{ message: msg("a"), labelIds: ["INBOX"] }] },
    { labelsAdded: [{ message: msg("b"), labelIds: ["TRASH"] }], labelsRemoved: [{ message: msg("b"), labelIds: ["INBOX"] }] },
    { labelsAdded: [{ message: msg("c"), labelIds: ["SPAM"] }] },
    { labelsRemoved: [{ message: msg("c"), labelIds: ["INBOX"] }] },
    { labelsAdded: [{ message: msg("d"), labelIds: ["STARRED", "Label_12", "IMPORTANT", "INBOX"] }] },
    { messagesAdded: [{ message: msg("e", ["SENT"]) }, { message: msg("f", ["DRAFT", "SENT"]) }, { message: msg("g", ["INBOX", "UNREAD"]) }] },
    { labelsAdded: [{ message: msg("h"), labelIds: ["UNREAD"] }], labelsRemoved: [{ message: msg("h"), labelIds: ["STARRED"] }] },
  ]);
  const s = actions.map((a) => `${a.threadId}:${a.action}`).sort();
  assert.deepEqual(s, ["a:done", "a:read", "b:trash", "c:spam", "d:label", "d:star", "e:sent", "h:unread", "h:unstar"]);
  assert.ok(COVERED_BY.done.includes("unsubscribe") && COVERED_BY.read.includes("unsubscribe"), "⌘D removes INBOX and UNREAD in Gmail too");
});

test("the persona: trimmed, capped, and the inbox's own name when none is set", () => {
  assert.deepEqual(cleanPersona({ name: "  Sam   Lee ", about: " runs a bakery " }, "x"), { name: "Sam Lee", about: "runs a bakery" });
  assert.deepEqual(cleanPersona(undefined, "Ann Example"), { name: "Ann Example", about: "" });
  assert.deepEqual(cleanPersona({ name: "" }, ""), { name: "the owner", about: "" });
  assert.equal(cleanPersona({ name: "n".repeat(200), about: "a".repeat(900) }, "").about.length, 300);
});

test("SQL: the study adds pages up, keeps 50 reply times, logs actions once, one step and one history read at a time", async () => {
  const db = new PGlite();
  await db.exec(HABITS_SCHEMA);
  const add = (threads: StudyThread[]) => db.query(ADD_HABITS_SQL, ["o@x.com", "me@x.com", factsJson(pageFacts(threads, ME, NOW))]);
  const answered = (i: number) =>
    t([m({ date: NOW - 10 * H - i * 60_000 }), m({ date: NOW - 9 * H - i * 60_000, fromMe: true, from: "me@x.com", to: ["ann@client.com"] })], { id: `t${i}` });
  await add(Array.from({ length: 30 }, (_, i) => answered(i)));
  await add(Array.from({ length: 30 }, (_, i) => answered(i + 30)));
  await add([t([m({ from: "news@shop.com", fromName: "", unread: true, listId: "<l>", unsubscribable: true })], { id: "n" })]);
  const rows = (await db.query<{ email: string; threads: number; received: number; replied_threads: number; sent_to: number; reply_ms: number[]; list_id: string; unsubscribable: boolean; last_at: Date }>("select * from sender_habits order by email")).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].email, "ann@client.com");
  assert.equal(rows[0].threads, 60);
  assert.equal(rows[0].received, 60);
  assert.equal(rows[0].replied_threads, 60);
  assert.equal(rows[0].sent_to, 60);
  assert.equal(rows[0].reply_ms.length, MAX_REPLY_SAMPLES);
  assert.equal(rows[0].last_at.getTime(), NOW - 10 * H);
  assert.equal(rows[1].list_id, "<l>");
  assert.equal(rows[1].unsubscribable, true);

  // The log: Done in the app, then Gmail reports INBOX removed for the same conversation.
  const log = (id: string, thread: string, action: string, source: string) => db.query(LOG_ACTION_SQL, [id, "o@x.com", "me@x.com", thread, action, source, "", "ann@client.com", COVERED_BY[action] || [action]]);
  await log("1", "t1", "done", "app");
  await log("2", "t1", "done", "mailbox");
  await log("3", "t1", "read", "mailbox");
  await log("4", "t2", "done", "mailbox");
  await log("5", "t3", "unsubscribe", "app");
  await log("6", "t3", "label", "mailbox");
  await log("7", "t3", "done", "mailbox");
  await log("8", "t1", "done", "app");
  const kept = (await db.query<{ id: string }>("select id from mail_actions order by id")).rows.map((r) => r.id);
  assert.deepEqual(kept, ["1", "3", "4", "5", "8"], "Gmail's copy of an action Sterling Mail logged is skipped; the app's own repeats are kept");

  // One study step at a time; a dead one is taken over after 2 minutes.
  await db.query("insert into mail_study (owner_email, account_email, status) values ('o@x.com', 'me@x.com', 'running')");
  assert.equal((await db.query(CLAIM_STUDY_SQL, ["o@x.com", "me@x.com"])).rows.length, 1);
  assert.equal((await db.query(CLAIM_STUDY_SQL, ["o@x.com", "me@x.com"])).rows.length, 0, "already running");
  await db.query("update mail_study set running_at = now() - interval '3 minutes'");
  assert.equal((await db.query(CLAIM_STUDY_SQL, ["o@x.com", "me@x.com"])).rows.length, 1, "a step that died");
  await db.query("update mail_study set status = 'done', running_at = null");
  assert.equal((await db.query(CLAIM_STUDY_SQL, ["o@x.com", "me@x.com"])).rows.length, 0, "a finished study takes no steps");

  // History: only the read that moves the mark on keeps what it found.
  await db.query("update mail_study set history_id = '100'");
  assert.equal((await db.query(MOVE_HISTORY_SQL, ["o@x.com", "me@x.com", "100", "150"])).rows.length, 1);
  assert.equal((await db.query(MOVE_HISTORY_SQL, ["o@x.com", "me@x.com", "100", "160"])).rows.length, 0, "another read got there first");
  await db.close();
});

test("the signature stands in for a missing 'about': company and role, without the name, phone or email", () => {
  assert.equal(signatureAbout("Alex Morgan\nFounder, Morgan & Reed\nMorganReed.example\n202-555-0100\nalex@morganreed.example", "Alex Morgan"), 'their email signature reads "Founder, Morgan & Reed · MorganReed.example"');
  assert.equal(signatureAbout("Alex Morgan\nMorganReed.example (https://morganreed.example/)", "Alex Morgan"), 'their email signature reads "MorganReed.example"', "a link's address, written out by htmlToText, is left off");
  assert.equal(signatureAbout("--\nSam Lee\n+1 (212) 555-0199 ext 4", "Sam Lee"), "");
  assert.equal(signatureAbout("", "Sam"), "");
  assert.ok(signatureAbout("x".repeat(500), "").length < 250, "capped");
});
