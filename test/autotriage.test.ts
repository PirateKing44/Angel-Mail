import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DEFAULT_ENABLED, DEFAULT_MODEL, SEED_INBOXES_SQL, SEED_INBOX_SQL, MODELS, notRunning, triageMenu, type TriageFacts, AGENT_CLAIM_SQL, AUTO_TRIAGE_REF, AUTOTRIAGE_SCHEMA, sweepModel, sweepSince, CLAIM_RUN_SQL, agentDue, TRIAGE_SCHEMA, costUsd, estimate, isDue, learningNotes, pickCandidates, readModelItems, rulesTriage, systemPrompt, userPrompt, voiceReplyTargets, MAX_VOICE_REPLIES, type Candidate, type PastItem } from "../lib/autotriage.ts";

import { MIGRATIONS, migrate } from "../lib/migrations.ts";

const H = 3600_000;

test("scheduler: off, agent-run and never-run inboxes; every 6/12/24 hours with an hour's slack for Vercel", () => {
  const now = Date.UTC(2026, 9, 27, 17, 20);
  const s = (over = {}) => ({ enabled: true, everyHours: 6, lastRunAt: now - 6 * H, model: "claude-opus-5-5" as const, ...over });
  assert.equal(isDue(s({ enabled: false }), now), false);
  assert.equal(isDue(s({ model: "agent" as const }), now), false, "the agent runs its own pass");
  assert.equal(isDue(s({ lastRunAt: null }), now), true);
  assert.equal(isDue(s(), now), true);
  assert.equal(isDue(s({ lastRunAt: now - 5 * H }), now), true, "a cron that started late last time");
  assert.equal(isDue(s({ lastRunAt: now - 4 * H }), now), false, "Run now a few hours ago");
  // Twice a day with crons at 11, 17, 23 UTC: 11 runs, 17 skips, 23 runs.
  assert.equal(isDue(s({ everyHours: 12, lastRunAt: now - 6 * H }), now), false);
  assert.equal(isDue(s({ everyHours: 12, lastRunAt: now - 12 * H }), now), true);
  assert.equal(isDue(s({ everyHours: 24, lastRunAt: now - 12 * H }), now), false);
  assert.equal(isDue(s({ everyHours: 24, lastRunAt: now - 23 * H }), now), true);
  // Claude Code on the Mac (Max plan) asks for itself: only inboxes set to "agent", on, and due.
  assert.equal(agentDue(s({ model: "agent" as const }), now), true);
  assert.equal(agentDue(s({ model: "agent" as const, lastRunAt: null }), now), true);
  assert.equal(agentDue(s({ model: "agent" as const, lastRunAt: now - 2 * H }), now), false);
  assert.equal(agentDue(s({ model: "agent" as const, enabled: false }), now), false);
  assert.equal(agentDue(s(), now), false, "an inbox the server triages");
});

test("candidates: Inbox only, newer than the last run, not already proposed since their last message, newest first", () => {
  const now = Date.UTC(2026, 9, 27, 12);
  const t = (id: string, hoursAgo: number, inInbox = true) => ({ id, date: now - hoursAgo * H, inInbox });
  const threads = [t("old", 80), t("a", 1), t("archived", 2, false), t("b", 3), t("seen", 4), t("again", 5), t("beforeRun", 10)];
  const proposedAt = new Map([
    ["seen", now - 3 * H], // proposed after its last message: skip
    ["again", now - 30 * H], // a new message came after it was proposed: look again
  ]);
  assert.deepEqual(pickCandidates(threads, { since: now - 8 * H, proposedAt, now }).map((x) => x.id), ["a", "b", "again"]);
  assert.deepEqual(pickCandidates(threads, { since: null, proposedAt, now }).map((x) => x.id), ["a", "b", "again", "beforeRun"], "first run: last 3 days");
  assert.equal(pickCandidates(threads, { since: null, proposedAt, now, max: 2 }).length, 2);
});

test("sweep now: since the last pass and anything the last 3 days left uncovered; runs where the server can start it", () => {
  const now = Date.UTC(2026, 10, 26, 13);
  const t = (id: string, hoursAgo: number, inInbox = true) => ({ id, date: now - hoursAgo * H, inInbox });
  const threads = [t("old", 80), t("lunch", 1), t("morning", 5), t("yesterday", 30), t("covered", 40)];
  const proposedAt = new Map([["covered", now - 39 * H]]);
  // The 7 am pass ran 6 hours ago: a scheduled run looks only after it, a sweep also further back.
  assert.deepEqual(pickCandidates(threads, { since: now - 6 * H, proposedAt, now }).map((x) => x.id), ["lunch", "morning"]);
  assert.deepEqual(pickCandidates(threads, { since: sweepSince(now - 6 * H, now), proposedAt, now }).map((x) => x.id), ["lunch", "morning", "yesterday"]);
  // Never run, or last run a week ago: the 3 days, or everything since that run.
  assert.equal(sweepSince(null, now), now - 72 * H);
  assert.equal(sweepSince(now - 168 * H, now), now - 168 * H);
  // An MCP agent's own schedule can't be started from here: the router's order instead.
  assert.equal(sweepModel("agent"), AUTO_TRIAGE_REF);
  assert.equal(sweepModel("rules"), "rules");
  assert.equal(sweepModel("worker"), "worker");
  assert.equal(sweepModel("claude-sonnet-5-5"), "claude-sonnet-5-5");
});

const cand = (id: string, over: Partial<Candidate> = {}): Candidate => ({
  id,
  date: 0,
  from: "Sam Lee <sam@client.com>",
  fromEmail: "sam@client.com",
  subject: "Hello",
  snippet: "",
  unread: true,
  lastFromMe: false,
  unsubscribable: false,
  starred: false,
  messages: 1,
  ...over,
});

test("the model's answer is checked: known threads only, one item each, unsubscribe only where offered, bad items dropped", () => {
  const when = (w: string) => (w === "tomorrow 8am" ? Date.now() + 86400000 : undefined);
  const cands = [cand("t1"), cand("t2", { unsubscribable: true }), cand("t3"), cand("t4"), cand("t5")];
  const raw = {
    summary: "  Five   emails. ",
    items: [
      { thread_id: "t1", action: "unsubscribe", reason: "promo", when: "", label: "", body: "" },
      { thread_id: "t2", action: "unsubscribe", reason: "Never opened", when: "", label: "", body: "" },
      { thread_id: "t2", action: "done", reason: "dup", when: "", label: "", body: "" },
      { thread_id: "t3", action: "reply", reason: "Asks for a time", when: "", label: "", body: "Hi Sam,\n\nTuesday works." },
      { thread_id: "t4", action: "remind", reason: "Waiting on Sam", when: "tomorrow 8am", label: "", body: "" },
      { thread_id: "t5", action: "remind", reason: "bad time", when: "whenever", label: "", body: "" },
      { thread_id: "nope", action: "done", reason: "unknown", when: "", label: "", body: "" },
      { thread_id: "t1", action: "trash", reason: "not allowed", when: "", label: "", body: "" },
    ],
  };
  const r = readModelItems(raw, cands, when);
  assert.deepEqual(r.items.map((i) => `${i.threadId}:${i.action}`), ["t2:unsubscribe", "t3:reply", "t4:remind"]);
  assert.equal(r.items[1].params.body, "Hi Sam,\n\nTuesday works.");
  assert.equal(typeof r.items[2].params.at, "number");
  assert.equal(r.summary, "Five emails.");
  assert.equal(r.dropped, 5);
  assert.deepEqual(readModelItems("garbage", cands, when).items, []);
  // The schema the API is held to: every field required, nothing extra.
  assert.deepEqual([...TRIAGE_SCHEMA.properties.items.items.required].sort(), ["action", "body", "label", "reason", "thread_id", "when"]);
});

test("learning notes: what the owner approved, turned down and changed, per sender; their reply edits", () => {
  const p = (over: Partial<PastItem>): PastItem => ({ action: "done", proposedAction: null, status: "applied", decidedBy: "Alex", fromEmail: "news@acme.com", from: "Acme", subject: "", ...over });
  const notes = learningNotes(
    [
      p({}),
      p({}),
      p({ status: "dismissed" }),
      p({ fromEmail: "jane@client.com", action: "remind", proposedAction: "done" }),
      p({ fromEmail: "promo@shop.com", action: "unsubscribe", status: "undone" }),
      p({ fromEmail: "x@y.com", status: "pending" }),
      p({ fromEmail: "z@y.com", status: "expired" }),
    ],
    [
      { subject: "Re: Pricing", changed: "you changed 2 paragraphs", note: "" },
      { subject: "Re: Intro", changed: null, note: "Too formal" },
    ],
    40,
    "Alex",
  );
  assert.deepEqual(notes, [
    "news@acme.com: Done (archive) approved 2×, turned down 1×",
    "jane@client.com: Done (archive) changed to Remind me 1×",
    "promo@shop.com: Unsubscribe turned down 1×",
    'Reply "Re: Pricing": Alex edited it before sending (you changed 2 paragraphs)',
    'Reply "Re: Intro": Alex sent it back with "Too formal"',
  ]);
  const prompt = userPrompt("alex@x.com", [cand("t1", { text: "x".repeat(4000) })], notes, Date.UTC(2026, 9, 27), "Alex");
  assert.match(prompt, /Inbox: alex@x\.com/);
  assert.match(prompt, /What Alex did with earlier proposals/);
  assert.match(prompt, /news@acme\.com: Done/);
  assert.ok(!prompt.includes("x".repeat(1501)), "each email is cut to 1500 characters");
});

test("free rules: archive automated mail, unsubscribe senders he keeps archiving, hold replies to questions, remind when he wrote last", () => {
  const r = rulesTriage(
    [
      cand("n1", { from: "Acme <news@acme.com>", fromEmail: "news@acme.com", label: "marketing", unsubscribable: true }),
      cand("n2", { from: "Shop <deals@shop.com>", fromEmail: "deals@shop.com", label: "marketing", unsubscribable: true }),
      cand("q1", { text: "Could we meet Tuesday?" }),
      cand("w1", { lastFromMe: true }),
      cand("fyi", { text: "Thanks, all set." }),
    ],
    [{ action: "done", proposedAction: null, status: "applied", decidedBy: "Alex", fromEmail: "deals@shop.com", from: "", subject: "" }],
  );
  assert.deepEqual(r.items.map((i) => `${i.threadId}:${i.action}`), ["n1:done", "n2:unsubscribe", "q1:reply", "w1:remind"]);
  assert.match(r.items[2].params.body!, /^Hi Sam,/);
  assert.ok(r.items.every((i) => i.reason));
});

test("cost: per run and per month at list prices; free options cost nothing", () => {
  assert.equal(costUsd("claude-opus-5-5", 1_000_000, 0), 4);
  assert.equal(costUsd("claude-sonnet-5-5", 0, 1_000_000), 10);
  assert.equal(costUsd("rules", 1_000_000, 1_000_000), 0);
  const opus = estimate("claude-opus-5-5", 3, 5);
  assert.ok(Math.abs(opus.perRun - 0.116) < 1e-9);
  assert.ok(Math.abs(opus.perMonth - 0.116 * 3 * 30 * 5) < 1e-9);
  assert.ok(estimate("claude-haiku-5-5", 3, 5).perMonth < 2);
});

test("one run per inbox at a time; a stuck claim is taken over after 10 minutes", async () => {
  const pg = new PGlite();
  await pg.exec(AUTOTRIAGE_SCHEMA);
  await pg.query("insert into autotriage_settings (owner_email, account_email, enabled) values ('alex', 'a@x.com', true)");
  const claim = () => pg.query(CLAIM_RUN_SQL, ["alex", "a@x.com"]).then((r) => r.rows.length);
  const both = await Promise.all([claim(), claim()]);
  assert.deepEqual(both.sort(), [0, 1]);
  assert.equal(await claim(), 0);
  await pg.query("update autotriage_settings set running_at = now() - interval '11 minutes'");
  assert.equal(await claim(), 1);
  assert.equal(await pg.query(CLAIM_RUN_SQL, ["other", "a@x.com"]).then((r) => r.rows.length), 0);
});

test("an agent pass takes the inbox once: two Macs asking at the same moment get it once", async () => {
  const pg = new PGlite();
  await pg.exec(AUTOTRIAGE_SCHEMA);
  await pg.query("insert into autotriage_settings (owner_email, account_email, enabled, model) values ('alex', 'a@x.com', true, 'agent'), ('alex', 'b@x.com', true, 'claude-haiku-5-5'), ('alex', 'c@x.com', false, 'agent')");
  const claim = (account: string, last: Date | null) => pg.query(AGENT_CLAIM_SQL, ["alex", account, last]).then((r) => r.rows.length);
  const first = await Promise.all([claim("a@x.com", null), claim("a@x.com", null)]);
  assert.deepEqual(first.sort(), [0, 1], "never run: one of two takes it");
  const at = (await pg.query<{ t: Date }>("select last_run_at as t from autotriage_settings where account_email = 'a@x.com'")).rows[0].t;
  assert.equal(await claim("a@x.com", null), 0, "read before the first run: too late");
  const read = new Date(new Date(at).getTime()); // what triage_candidates read (ms)
  assert.deepEqual((await Promise.all([claim("a@x.com", read), claim("a@x.com", read)])).sort(), [0, 1], "a later pass: once again");
  assert.equal(await claim("b@x.com", null), 0, "the server runs this inbox");
  assert.equal(await claim("c@x.com", null), 0, "off");
});

test("the prompt is written for whoever owns the inbox (the profile's persona), never a fixed name", () => {
  const sam = systemPrompt({ name: "Sam Lee", about: "runs a bakery with two shops" });
  assert.match(sam, /^You triage Sam Lee's email inbox\. About Sam Lee: runs a bakery with two shops\./);
  assert.match(sam, /in Sam Lee's voice/);
  assert.match(sam, /Answer only with the JSON object\.$/);
  const plain = systemPrompt();
  assert.match(plain, /^You triage the owner's email inbox\. For each email/);
  for (const p of [sam, plain]) assert.ok(!/Alex|Morgan|\bhe\b|\bhis\b|\bhim\b/.test(p), "no hardcoded owner, no assumed pronouns");
  assert.equal(systemPrompt({ name: "Sam Lee", about: "" }), systemPrompt({ name: "Sam Lee", about: "" }), "the same text every run, so it caches");
  const notes = learningNotes([], [{ subject: "Re: Hi", changed: null, note: "Shorter" }]);
  assert.deepEqual(notes, ['Reply "Re: Hi": The owner sent it back with "Shorter"']);
});

test("voice replies: on Automatic only the suggested replies are written again by Draft for me's writer, at most 10 a pass", () => {
  const cands = [
    { id: "t1", from: "Dana Ortiz <dana@example.com>", fromEmail: "dana@example.com", subject: "Q4 planning call" },
    { id: "t2", from: "news@example.com", fromEmail: "news@example.com", subject: "Weekly digest" },
    { id: "t3", from: '"Lee, Sam" <sam@example.com>', fromEmail: "sam@example.com", subject: "RE: the deck" },
  ];
  const items = [
    { threadId: "t1", action: "reply" as const, params: { body: "Sure." }, reason: "asks to move a call" },
    { threadId: "t2", action: "done" as const, params: {}, reason: "newsletter" },
    { threadId: "t3", action: "reply" as const, params: { body: "Yes" }, reason: "asks for the deck" },
    { threadId: "gone", action: "reply" as const, params: { body: "?" }, reason: "not a candidate" },
  ];
  assert.deepEqual(voiceReplyTargets(items, cands), [
    { index: 0, threadId: "t1", to: [{ name: "Dana Ortiz", email: "dana@example.com" }], subject: "Re: Q4 planning call" },
    { index: 2, threadId: "t3", to: [{ name: "Lee, Sam", email: "sam@example.com" }], subject: "RE: the deck" },
  ]);
  const many = Array.from({ length: 14 }, (_, i) => ({ threadId: "t1", action: "reply" as const, params: {}, reason: "" }));
  assert.equal(voiceReplyTargets(many, cands).length, MAX_VOICE_REPLIES);
  assert.deepEqual(voiceReplyTargets(items, cands, 1).map((a) => a.index), [0]);
});

test("auto triage is on by itself, on Automatic, for every inbox without settings; off stays off", async () => {
  assert.equal(DEFAULT_ENABLED, true);
  assert.equal(DEFAULT_MODEL, AUTO_TRIAGE_REF);
  // A new inbox is due at the first round: nothing has to be pressed.
  assert.equal(isDue({ enabled: DEFAULT_ENABLED, everyHours: 6, lastRunAt: null, model: DEFAULT_MODEL }, Date.now()), true);
  const pg = new PGlite();
  await migrate(pg, MIGRATIONS);
  const run = (sql: string, p: unknown[] = []) => pg.query(sql, p).then((r) => r.rows as Record<string, unknown>[]);
  await run("insert into accounts (id, name) values ('a1', ''), ('a2', '') on conflict do nothing");
  await run("insert into account_members (owner_email, account_id) values ('alex@example.com', 'a1'), ('sam@example.com', 'a2'), ('notokens@example.com', 'a2')");
  for (const [e, a] of [["alex@example.com", "a1"], ["work@example.com", "a1"], ["off@example.com", "a1"], ["sam@example.com", "a2"], ["nobodys@example.com", "a2"]]) await run("insert into google_accounts (email, refresh_token_enc, account_id) values ($1, 'enc', $2)", [e, a]);
  await run("insert into account_links (owner_email, account_email, position, account_id) values ('alex@example.com', 'work@example.com', 1, 'a1'), ('alex@example.com', 'off@example.com', 2, 'a1'), ('gone@example.com', 'nobodys@example.com', 1, 'a2')");
  await run("insert into autotriage_settings (owner_email, account_email, account_id, enabled, model) values ('alex@example.com', 'off@example.com', 'a1', false, 'rules')");
  const seeded = (await run(SEED_INBOXES_SQL, [DEFAULT_MODEL])).map((r) => r.account_email).sort();
  assert.deepEqual(seeded, ["alex@example.com", "sam@example.com", "work@example.com"], "own and linked inboxes; not one whose owner is gone, not one without tokens");
  assert.deepEqual(await run("select owner_email, account_email, account_id, enabled, model from autotriage_settings order by account_email"), [
    { owner_email: "alex@example.com", account_email: "alex@example.com", account_id: "a1", enabled: true, model: "auto" },
    { owner_email: "alex@example.com", account_email: "off@example.com", account_id: "a1", enabled: false, model: "rules" },
    { owner_email: "sam@example.com", account_email: "sam@example.com", account_id: "a2", enabled: true, model: "auto" },
    { owner_email: "alex@example.com", account_email: "work@example.com", account_id: "a1", enabled: true, model: "auto" },
  ]);
  // Every later round leaves what is there alone, whatever the owner chose.
  await run("update autotriage_settings set enabled = false where account_email = 'work@example.com'");
  assert.deepEqual(await run(SEED_INBOXES_SQL, [DEFAULT_MODEL]), []);
  await run(SEED_INBOX_SQL, ["alex@example.com", "work@example.com", DEFAULT_MODEL]);
  assert.deepEqual(await run("select enabled from autotriage_settings where account_email = 'work@example.com'"), [{ enabled: false }]);
});

test("the menu shows only what can run; an inbox that is on but isn't being sorted says so", () => {
  const now = Date.now();
  const none: TriageFacts = { missing: { "claude-haiku-5-5": "Anthropic isn't connected", "api-agent": "Anthropic isn't connected" }, ai: false, workers: { any: false, online: false }, agents: false };
  const all = MODELS.filter((m) => ["claude-haiku-5-5", "api-agent", "rules", "worker", "agent"].includes(m.id));
  const ids = (f: TriageFacts, use: string[] = []) => triageMenu(all, f, use).map((m) => m.id).sort();
  assert.deepEqual(ids(none), ["rules"]);
  assert.deepEqual(ids(none, ["agent"]), ["agent", "rules"], "the current choice stays visible");
  assert.deepEqual(ids({ ...none, missing: {}, workers: { any: true, online: false }, agents: true }), ["agent", "api-agent", "claude-haiku-5-5", "rules", "worker"]);
  const why = (model: string, f: Partial<TriageFacts> = {}, over: { enabled?: boolean; lastRunAt?: number | null } = {}) => notRunning({ enabled: true, model, lastRunAt: null, ...over }, { ...none, ...f }, now);
  assert.equal(why("agent", {}, { enabled: false }), null, "off is off");
  assert.match(why("agent")!, /no agent is connected/);
  assert.match(why("agent", { agents: true })!, /Waiting for your agent/);
  assert.equal(why("agent", { agents: true }, { lastRunAt: now - 3 * H }), null);
  assert.match(why("worker")!, /no worker is set up/);
  assert.match(why("worker", { workers: { any: true, online: false } })!, /offline/);
  assert.equal(why("worker", { workers: { any: true, online: true } }), null);
  assert.equal(why("claude-haiku-5-5"), "Not running: Anthropic isn't connected.");
  assert.match(why("auto")!, /Only the free built-in rules/);
  assert.equal(why("auto", { ai: true }), null);
  assert.equal(why("rules"), null);
});
