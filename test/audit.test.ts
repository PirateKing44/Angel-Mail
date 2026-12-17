import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  ACTION_WORDS,
  AUDIT_ACTIONS,
  AUDIT_KEEP_DAYS,
  AUDITED_TOOLS,
  INSERT_AUDIT_SQL,
  LIST_AUDIT_SQL,
  PURGE_AUDIT_SQL,
  actionsFor,
  cleanEvent,
  toEvent,
  toolEvent,
  type AuditInput,
} from "../lib/audit.ts";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";

const TOOLS_SOURCE = readFileSync(new URL("../lib/agent.ts", import.meta.url), "utf8");

// A send with everything a careless caller might hand over: the email's text, its subject and the
// recipients' addresses, in the fields and in details under every name we can think of.
const BODY = "Hi Dana, the contract is attached. Can we sign Thursday at 3pm? Love, Pat";
const SUBJECT = "Contract for Thursday";
const sample: AuditInput = {
  owner: "Owner@Example.com",
  actor: { kind: "agent", id: "tok123", label: "Claude Code" },
  action: "send",
  inbox: "work@example.com",
  target: SUBJECT, // not an id: dropped
  details: {
    recipients: 2,
    delivered: 2,
    failed: 0,
    tracked: true,
    via: "chat",
    body: BODY,
    subject: SUBJECT,
    html: `<p>${BODY}</p>`,
    to: ["dana@client.com", "lee@client.com"],
    snippet: BODY.slice(0, 40),
    area: SUBJECT, // a word field holding text: dropped (spaces)
    provider: "dana@client.com", // a word field holding an address: dropped (@)
    kind: "Contract", // a word field takes only its listed words
    items: "2", // the wrong type: dropped
    nested: { body: BODY },
  },
};

test("no mail content can be written: bodies, subjects and addresses never reach the row", () => {
  const row = cleanEvent(sample)!;
  assert.ok(row);
  const stored = JSON.stringify(row);
  for (const bit of [BODY, SUBJECT, "Contract for", "dana@client.com", "lee@client.com", "Hi Dana", "<p>"]) assert.ok(!stored.includes(bit), `the row holds ${bit}`);
  assert.deepEqual(row.details, { recipients: 2, delivered: 2, failed: 0, tracked: true, via: "chat" });
  assert.ok(!stored.includes("Contract"));
  assert.equal(row.target, null);
  assert.equal(row.owner_email, "owner@example.com");
  assert.equal(row.inbox, "work@example.com");
  assert.equal(row.actor_label, "Claude Code");
});

test("cleanEvent: only known actions and actors, an owner's address, ids that look like ids", () => {
  assert.equal(cleanEvent({ ...sample, action: "rm -rf" as never }), null);
  assert.equal(cleanEvent({ ...sample, owner: "not an address" }), null);
  assert.equal(cleanEvent({ ...sample, actor: { kind: "root" as never } }), null);
  // An agent's name with an address in it, or several lines, isn't kept as given.
  assert.equal(cleanEvent({ ...sample, actor: { kind: "agent", label: "pat@x.com's bot" } })!.actor_label, null);
  assert.equal(cleanEvent({ ...sample, actor: { kind: "agent", label: "Codex\non the\tmini" } })!.actor_label, "Codex on the mini");
  // The owner has no label; ids keep their shape.
  assert.equal(cleanEvent({ ...sample, actor: { kind: "owner", label: "Me" } })!.actor_label, null);
  assert.equal(cleanEvent({ ...sample, target: "18c2f0a9b1e4d7c3" })!.target, "18c2f0a9b1e4d7c3");
  assert.equal(cleanEvent({ ...sample, inbox: "Re: hello" })!.inbox, null);
  assert.equal(cleanEvent({ ...sample, details: { recipients: -1, rows: 1.5, delivered: 1e12 } })!.details.recipients, undefined);
});

test("every action has words, and the filter groups cover them all once", () => {
  const all = Object.values(AUDIT_ACTIONS).flat();
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(Object.keys(ACTION_WORDS).sort(), [...all].sort());
  assert.deepEqual(actionsFor("sends"), ["send", "send_failed", "send.schedule", "send.unschedule"]);
  assert.equal(actionsFor("nope"), null);
  assert.equal(actionsFor(undefined), null);
});

test("toolEvent: the MCP tools that change something, with ids and counts, never their text", () => {
  // Every audited tool is a real MCP tool.
  for (const t of AUDITED_TOOLS) assert.ok(TOOLS_SOURCE.includes(`name: "${t}"`), t);
  assert.equal(toolEvent("search_mail", { query: "x" }, {}, true), null);
  const e = toolEvent("request_send", { account: "work@example.com", to: ["dana@client.com"], subject: SUBJECT, body: BODY, attachments: [{}, {}] }, { review_id: "abc123", subject: SUBJECT }, true)!;
  assert.deepEqual(e, { action: "mcp.request_send", inbox: "work@example.com", target: "abc123", details: { ok: true, files: 2 } });
  const p = toolEvent("propose_actions", { items: [1, 2, 3], title: SUBJECT }, { proposal_id: "p1" }, true)!;
  assert.deepEqual(p.details, { ok: true, items: 3 });
  assert.equal(toolEvent("revise_draft", { review_id: "r9", body: BODY }, null, false)!.target, "r9");
  const row = cleanEvent({ owner: "o@x.com", actor: { kind: "agent", id: "t" }, ...e })!;
  assert.ok(!JSON.stringify(row).includes("Contract"));
});

test("every place that sends or decides writes through the one helper", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("lib/sendmail.ts"), /action: "send_failed"/);
  assert.match(read("lib/sendmail.ts"), /action: "send",/);
  assert.match(read("lib/pending.ts"), /action: `review\.\$\{d\}`/);
  for (const a of ["proposal.create", "proposal.approve", "proposal.dismiss", "proposal.undo", "proposal.remove", "proposal.auto_apply"]) assert.ok(read("lib/proposals.ts").includes(`"${a}"`), a);
  for (const a of ["token.create", "worker.create", "token.revoke", "worker.revoke", "token.pause", "token.resume", "token.change"]) assert.ok(read("lib/tokens.ts").includes(`"${a}"`), a);
  assert.match(read("lib/aikeys.ts"), /"ai_key\.add"/);
  assert.match(read("lib/aikeys.ts"), /"ai_key\.remove"/);
  assert.match(read("lib/accountdata.ts"), /"data\.export"/);
  assert.match(read("lib/accountdata.ts"), /"account\.delete"/);
  assert.match(read("lib/session.ts"), /action: "signin"/);
  assert.match(read("app/mcp/route.ts"), /toolEvent\(name, args, out, ok\)/);
  // Nothing else writes the table.
  for (const f of ["lib/sendmail.ts", "lib/pending.ts", "lib/proposals.ts", "lib/tokens.ts", "lib/aikeys.ts", "lib/accountdata.ts", "app/mcp/route.ts"]) assert.ok(!read(f).includes("insert into audit_events"), f);
});

// The table as the migrations make it.
async function db() {
  const pg = new PGlite();
  await migrate(pg, MIGRATIONS);
  const put = (e: AuditInput) => {
    const r = cleanEvent(e)!;
    return pg.query(INSERT_AUDIT_SQL, [r.owner_email, r.actor_kind, r.actor_id, r.actor_label, r.action, r.inbox, r.target, JSON.stringify(r.details)]);
  };
  return { pg, put };
}

test("the table is append-only: updates are refused, rows go only by age or with the owner", async () => {
  const { pg, put } = await db();
  await put(sample);
  await assert.rejects(pg.query("update audit_events set action = 'signin'"), /append-only/);
  await assert.rejects(pg.query("update audit_events set details = '{\"body\": \"x\"}'::jsonb"), /append-only/);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from audit_events")).rows[0].n, 1);
  // The account: the one account by default, the owner's membership when the statement names none.
  await pg.query("insert into accounts (id) values ('acct_b')");
  await pg.query("insert into account_members (owner_email, account_id) values ('b@x.com', 'acct_b')");
  await pg.query("select set_config('app.account_id', '*', false)");
  await put({ owner: "b@x.com", actor: { kind: "system", id: "autotriage" }, action: "proposal.create", details: { items: 3 } });
  await pg.query("select set_config('app.account_id', '', false)");
  const accounts = (await pg.query<{ owner_email: string; account_id: string }>("select owner_email, account_id from audit_events order by id")).rows;
  assert.deepEqual(accounts, [
    { owner_email: "owner@example.com", account_id: "default" },
    { owner_email: "b@x.com", account_id: "acct_b" },
  ]);
});

test("the Activity list: the owner's own, newest first, by group, a page at a time", async () => {
  const { pg, put } = await db();
  const owner = "o@x.com";
  for (const action of ["signin", "send", "review.send", "token.create", "send"] as const) await put({ owner, actor: { kind: "owner" }, action });
  await put({ owner: "other@x.com", actor: { kind: "owner" }, action: "send" });
  const all = (await pg.query<Record<string, unknown>>(LIST_AUDIT_SQL, [owner, null, null, 10])).rows.map(toEvent);
  assert.deepEqual(all.map((e) => e.action), ["send", "token.create", "review.send", "send", "signin"]);
  const sends = (await pg.query<Record<string, unknown>>(LIST_AUDIT_SQL, [owner, actionsFor("sends"), null, 10])).rows.map(toEvent);
  assert.deepEqual(sends.map((e) => e.action), ["send", "send"]);
  const page2 = (await pg.query<Record<string, unknown>>(LIST_AUDIT_SQL, [owner, null, all[1].id, 2])).rows.map(toEvent);
  assert.deepEqual(page2.map((e) => e.action), ["review.send", "send"]);
  assert.match(all[0].at, /^\d{4}-\d{2}-\d{2}T/);
});

test("retention: events older than a year are purged, newer ones stay", async () => {
  const { pg, put } = await db();
  await put({ owner: "o@x.com", actor: { kind: "owner" }, action: "send" });
  await put({ owner: "o@x.com", actor: { kind: "owner" }, action: "signin" });
  // Back-dating needs the trigger out of the way (an operator could; the app never updates).
  await pg.exec("alter table audit_events disable trigger audit_events_append_only");
  await pg.query(`update audit_events set at = now() - interval '${AUDIT_KEEP_DAYS + 1} days' where action = 'send'`);
  await pg.query(`update audit_events set at = now() - interval '${AUDIT_KEEP_DAYS - 1} days' where action = 'signin'`);
  await pg.exec("alter table audit_events enable trigger audit_events_append_only");
  const gone = await pg.query(`${PURGE_AUDIT_SQL} returning action`);
  assert.deepEqual(gone.rows, [{ action: "send" }]);
  assert.deepEqual((await pg.query("select action from audit_events")).rows, [{ action: "signin" }]);
});
