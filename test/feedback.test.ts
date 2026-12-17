import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { diffParagraphs, paragraphs, reviewDiff } from "../lib/diff.ts";
import { QUEUE_COLUMNS, REVISE_SQL, waitForDecision } from "../lib/queue.ts";
import type { OutgoingMail } from "../lib/types.ts";

const mail = (over: Partial<OutgoingMail>): OutgoingMail => ({ to: [{ name: "Jordan", email: "jordan@x.com" }], cc: [], bcc: [], subject: "Pilot", html: "", snippetIds: [], track: true, ...over });

test("paragraphs leave out the quoted thread and the signature", () => {
  const html =
    '<p>Hi Jordan,</p><div>Two   things.</div><p><br></p><div class="gmail_signature">Alex Morgan</div>' +
    '<div class="gmail_quote">On Mon, Jordan wrote:<blockquote>old</blockquote></div>';
  assert.deepEqual(paragraphs(html), ["Hi Jordan,", "Two things."]);
  assert.deepEqual(paragraphs('<p>One</p><br><div class="gmail_quote">quoted</div>'), ["One"]);
});

test("paragraph diff: same, changed, added, removed", () => {
  const d = diffParagraphs(["Hi Jordan,", "We can start Monday.", "Pricing is $5k.", "Best, Alex"], ["Hi Jordan,", "We can start Tuesday.", "Best, Alex", "PS: bring the deck"]);
  assert.deepEqual(d, [
    { op: "same", text: "Hi Jordan," },
    { op: "changed", before: "We can start Monday.", after: "We can start Tuesday." },
    { op: "removed", text: "Pricing is $5k." },
    { op: "same", text: "Best, Alex" },
    { op: "added", text: "PS: bring the deck" },
  ]);
  assert.deepEqual(diffParagraphs([], ["New"]), [{ op: "added", text: "New" }]);
  assert.deepEqual(diffParagraphs(["Old"], []), [{ op: "removed", text: "Old" }]);
});

test("review diff summary: subject, recipients and paragraphs", () => {
  const agent = mail({ subject: "Pilot", html: "<p>Hi Jordan,</p><p>Long intro.</p><p>Monday works.</p>" });
  const same = reviewDiff(agent, { ...agent, html: "<div>Hi Jordan,</div><div>Long intro.</div><div>Monday works.</div>" });
  assert.equal(same.edited, false);
  assert.equal(same.summary, "sent as written");
  const d = reviewDiff(agent, mail({ subject: "Pilot: Tuesday", html: "<p>Hi Jordan,</p><p>Tuesday works.</p>", cc: [{ name: "", email: "Sam@x.com" }] }));
  assert.equal(d.edited, true);
  assert.deepEqual(d.subject, { before: "Pilot", after: "Pilot: Tuesday" });
  assert.deepEqual(d.recipientsAdded, ["sam@x.com"]);
  assert.equal(d.changedParagraphs, 2);
  assert.equal(d.summary, "you changed the subject and 2 paragraphs, and added sam@x.com");
  const removed = reviewDiff(mail({ to: [{ name: "", email: "a@x.com" }, { name: "", email: "b@x.com" }], html: "<p>Hi</p>" }), mail({ to: [{ name: "", email: "a@x.com" }], html: "<p>Hi</p>" }));
  assert.equal(removed.summary, "you removed b@x.com");
});

const TABLE = `
create table pending_sends (
  id text primary key, owner_email text not null, account_email text not null, payload jsonb not null,
  requested_by text not null default '', status text not null default 'pending', result jsonb,
  created_at timestamptz not null default now(), decided_at timestamptz
);
alter table pending_sends add column if not exists approved_via text;
${QUEUE_COLUMNS}`;

test("revise_draft: only the agent's own open item, next version, old one kept in history with the note", async () => {
  const pg = new PGlite();
  await pg.exec(TABLE);
  const add = (id: string, status: string, token = "tok-codex") =>
    pg.query(`insert into pending_sends (id, owner_email, account_email, payload, token_id, status, note) values ($1, 'o', 'o', '{"subject":"v1"}', $2, $3, 'shorter')`, [id, token, status]);
  const revise = (id: string, token = "tok-codex") =>
    pg.query<{ version: number; status: string; note: string; history: unknown[]; payload: { subject: string } }>(REVISE_SQL, ['o', id, token, '{"subject":"v2"}', JSON.stringify([{ version: 1, note: "shorter" }]), null]).then((r) => r.rows);
  await add("back", "returned");
  const r = await revise("back");
  assert.equal(r[0].version, 2);
  assert.equal(r[0].status, "pending");
  assert.equal(r[0].note, "");
  assert.equal(r[0].payload.subject, "v2");
  assert.deepEqual(r[0].history, [{ version: 1, note: "shorter" }]);
  assert.equal((await revise("back"))[0].version, 3, "a waiting item can be revised again");
  for (const s of ["sent", "discarded", "rejected", "sending", "failed"]) {
    await add(`x-${s}`, s);
    assert.deepEqual(await revise(`x-${s}`), [], s);
  }
  await add("theirs", "returned", "tok-claude");
  assert.deepEqual(await revise("theirs"), [], "another token's item");
});

test("wait_for_review returns as soon as one is decided, or when the time is up", async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) };
  let reads = 0;
  const decided = await waitForDecision(async () => (++reads < 4 ? [{ status: "pending" }, { status: "pending" }] : [{ status: "pending" }, { status: "returned" }]), { timeoutMs: 50_000, intervalMs: 1500, ...clock });
  assert.equal(decided.decided, true);
  assert.equal(reads, 4);
  assert.equal(t, 4500);
  t = 0;
  reads = 0;
  const timedOut = await waitForDecision(async () => (reads++, [{ status: "pending" }]), { timeoutMs: 5000, intervalMs: 1500, ...clock });
  assert.equal(timedOut.decided, false);
  assert.equal(t, 5000, "never waits past the timeout");
  const already = await waitForDecision(async () => [{ status: "sent" }], { timeoutMs: 50_000, ...clock });
  assert.equal(already.decided, true);
  const none = await waitForDecision(async () => [], { timeoutMs: 50_000, ...clock });
  assert.equal(none.decided, false);
});
