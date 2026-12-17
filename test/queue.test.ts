import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { CLAIM_SQL, CLAIM_STATUS, QUEUE_COLUMNS, agentName, approveRedirect, cleanNote, firstLine, goneVerdict, mailToSend, queueStatus } from "../lib/queue.ts";
import { validOutgoing } from "../lib/compose.ts";
import type { OutgoingMail } from "../lib/types.ts";

// The table as lib/db.ts makes it, then the queue's columns.
const TABLE = `
create table pending_sends (
  id text primary key, owner_email text not null, account_email text not null, payload jsonb not null,
  requested_by text not null default '', status text not null default 'pending', result jsonb,
  created_at timestamptz not null default now(), decided_at timestamptz
);
alter table pending_sends add column if not exists approved_via text;
${QUEUE_COLUMNS}`;

const HOUR2 = String(2 * 60 * 60 * 1000);
const OWNER = "alex@example.com";

async function db() {
  const pg = new PGlite();
  await pg.exec(TABLE);
  const add = (id: string, kind = "send_request", status = "pending", ageMin = 0) =>
    pg.query(
      `insert into pending_sends (id, owner_email, account_email, payload, kind, status, created_at) values ($1, $2, $2, '{"subject":"x"}', $3, $4, now() - ($5::text || ' minutes')::interval)`,
      [id, OWNER, kind, status, String(ageMin)],
    );
  const claim = (id: string, decision: "send" | "return" | "discard", via: "page" | "chat" = "page", note: string | null = null, owner = OWNER) =>
    pg.query<{ id: string; status: string; note: string }>(CLAIM_SQL, [owner, id, CLAIM_STATUS[decision], via, HOUR2, note]).then((r) => r.rows);
  return { pg, add, claim };
}

test("the same item can only be claimed once, even by presses at the same moment", async () => {
  const { add, claim } = await db();
  await add("a1");
  const results = await Promise.all([claim("a1", "send"), claim("a1", "send"), claim("a1", "send", "chat"), claim("a1", "discard")]);
  assert.equal(results.filter((r) => r.length === 1).length, 1);
  assert.deepEqual(await claim("a1", "send"), []);
});

test("an agent (chat) can only send a waiting send request under 2 hours old", async () => {
  const { add, claim } = await db();
  await add("draft", "draft");
  await add("old", "send_request", "pending", 121);
  await add("fresh", "send_request", "pending", 5);
  assert.deepEqual(await claim("draft", "send", "chat"), []);
  assert.deepEqual(await claim("old", "send", "chat"), []);
  assert.equal((await claim("fresh", "send", "chat"))[0].status, "sending");
  // Alex can still send the old one and the draft himself.
  assert.equal((await claim("old", "send"))[0].status, "sending");
  assert.equal((await claim("draft", "send"))[0].status, "sending");
});

test("send back keeps the note; Alex may still send or discard what he sent back, an agent may not", async () => {
  const { add, claim } = await db();
  await add("r1");
  const back = await claim("r1", "return", "page", "Shorter, please");
  assert.equal(back[0].status, "returned");
  assert.equal(back[0].note, "Shorter, please");
  assert.deepEqual(await claim("r1", "return"), [], "sending back twice is a no-op");
  assert.deepEqual(await claim("r1", "send", "chat"), []);
  const sent = await claim("r1", "send");
  assert.equal(sent[0].status, "sending");
  assert.equal(sent[0].note, "Shorter, please", "the note stays on the item");
  assert.deepEqual(await claim("r1", "discard"), []);
});

test("another owner's item, and finished items, can't be claimed", async () => {
  const { add, claim } = await db();
  await add("o1");
  assert.deepEqual(await claim("o1", "send", "page", null, "someone@else.com"), []);
  for (const s of ["sent", "discarded", "rejected", "failed", "superseded", "sending"]) {
    await add(`s-${s}`, "send_request", s);
    assert.deepEqual(await claim(`s-${s}`, "send"), [], s);
    assert.deepEqual(await claim(`s-${s}`, "discard"), [], s);
  }
});

test("old approval links land on the queue item", () => {
  assert.equal(approveRedirect("AbC_123-xyz"), "/?review=AbC_123-xyz");
  assert.equal(approveRedirect(null), "/?view=agent");
  assert.equal(approveRedirect("../../etc"), "/?view=agent");
  assert.equal(approveRedirect("x"), "/?view=agent");
});

test("statuses and names as Alex sees them", () => {
  assert.equal(queueStatus("pending"), "waiting");
  assert.equal(queueStatus("rejected"), "discarded");
  assert.equal(queueStatus("returned"), "returned");
  assert.equal(agentName("Codex email management"), "Codex");
  assert.equal(agentName("Claude Code on laptop"), "Claude");
  assert.equal(agentName("Hermes"), "Hermes");
  assert.equal(agentName("Grok Bot"), "Grok");
  assert.equal(agentName("My very long custom agent name"), "My very long cust…");
  assert.equal(agentName(""), "Agent");
  assert.equal(cleanNote("  shorter\r\nplease  "), "shorter\nplease");
  assert.equal(cleanNote("x".repeat(3000)).length, 2000);
  assert.equal(firstLine("<p>Hi Jordan,</p><p>Quick one &amp; done.</p>"), "Hi Jordan, Quick one & done.");
});

test("a draft gone from Gmail: sent if this inbox wrote in the conversation since, else discarded", () => {
  const made = Date.parse("2026-10-23T14:00:00Z");
  assert.equal(goneVerdict(made, "Re: Follow up", [{ date: made - 86400000, fromMe: false }, { date: made + 600000, fromMe: true }]), "sent");
  assert.equal(goneVerdict(made, "Follow up", [{ date: made - 86400000, fromMe: true }]), "discarded");
  assert.equal(goneVerdict(made, "Follow up", []), "discarded");
  assert.equal(goneVerdict(made, "Follow up", [{ date: made + 1000, fromMe: true, subject: "Something else" }]), "discarded");
  assert.equal(goneVerdict(made, "Follow up", [{ date: made + 1000, fromMe: true, subject: "RE: follow up" }]), "sent");
});

test("Alex's edited version is what gets sent, through the item's draft", () => {
  const frozen: OutgoingMail = { to: [{ name: "", email: "jordan@x.com" }], cc: [], bcc: [], subject: "Pricing", html: "<p>Agent text</p>", snippetIds: [], track: true, draftId: "r-1" };
  assert.equal(mailToSend(frozen, undefined, "r-1"), frozen);
  // What the composer posts: his words, a recipient he added, no draft id of its own yet.
  const edited = validOutgoing({ to: [{ name: "", email: "jordan@x.com" }, { name: "", email: "sam@x.com" }], subject: "Pricing (short)", html: "<p>Alex's text</p>" });
  const out = mailToSend(frozen, edited, "r-1");
  assert.equal(out.html, "<p>Alex's text</p>");
  assert.equal(out.subject, "Pricing (short)");
  assert.deepEqual(out.to.map((p) => p.email), ["jordan@x.com", "sam@x.com"]);
  assert.equal(out.draftId, "r-1");
  assert.equal(out.signatureHtml, undefined, "never taken from the request");
  assert.equal(mailToSend(frozen, { ...edited, draftId: "r-2" }, "r-1").draftId, "r-2");
});
