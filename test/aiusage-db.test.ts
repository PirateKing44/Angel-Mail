import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { MONTH_IMPACT_FACTS_SQL, impactFacts } from "../lib/aiusage.ts";
import { migrate } from "../lib/migrations.ts";

const owner = "owner@example.com";
const inbox = "inbox@example.com";
const from = "2026-12-01T00:00:00.000Z";
const to = "2027-01-01T00:00:00.000Z";
const key = (draft: string) => createHash("sha256").update(`draft:${draft}`).digest("hex");

test("monthly impact facts keep reviewed, proposed, generated, saved and sent separate", async () => {
  const pg = new PGlite();
  await migrate(pg);
  const run = (sql: string, params: unknown[] = []) => pg.query(sql, params);

  // Only successful sweeps in this month count as reviewed or suggested.
  await run(
    "insert into autotriage_runs (id, owner_email, account_email, model, started_at, candidates, items, error) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    ["sweep-ok-1", owner, inbox, "auto", "2026-12-05T12:00:00Z", 10, 7, null],
  );
  await run(
    "insert into autotriage_runs (id, owner_email, account_email, model, started_at, candidates, items, error) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    ["sweep-ok-2", owner, inbox, "auto", "2026-12-06T12:00:00Z", 5, 3, null],
  );
  await run(
    "insert into autotriage_runs (id, owner_email, account_email, model, started_at, candidates, items, error) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    ["sweep-refused", owner, inbox, "auto", "2026-12-07T12:00:00Z", 50, 0, "AI use reached"],
  );
  await run(
    "insert into autotriage_runs (id, owner_email, account_email, model, started_at, candidates, items, error) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    ["sweep-last-month", owner, inbox, "auto", "2026-11-30T23:59:59Z", 99, 99, null],
  );

  // Two successful writer runs happened this month.  One is an MCP draft
  // linked to a pending-send review, while the other is a composer draft.
  for (const [id, result, at, status] of [
    ["draft-composer", null, "2026-12-10T12:00:00Z", "ok"],
    ["draft-mcp", "pending-mcp", "2026-12-11T12:00:00Z", "ok"],
    ["draft-failed", null, "2026-12-12T12:00:00Z", "failed"],
    ["draft-before", null, "2026-11-30T12:00:00Z", "ok"],
  ] as const) {
    await run(
      "insert into skill_outcomes (id, owner_email, account_email, skill, engine, status, result_id, created_at) values ($1,$2,$3,'draft','api',$4,$5,$6)",
      [id, owner, inbox, status, result, at],
    );
  }

  // An automatic reply and an MCP draft both enter Gmail's draft queue.
  await run("insert into agent_proposals (id, owner_email, account_email, source) values ('proposal-auto',$1,$2,'auto')", [owner, inbox]);
  await run(
    "insert into agent_proposal_items (id, proposal_id, thread_id, action, result) values ('item-auto','proposal-auto','thread-auto','reply',$1::jsonb)",
    [JSON.stringify({ reviewId: "pending-auto" })],
  );
  for (const [id, draft, saved, sent] of [
    ["pending-auto", "provider-auto", "2026-12-08T12:00:00Z", "2026-12-09T12:00:00Z"],
    ["pending-mcp", "provider-mcp", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z"],
  ] as const) {
    await run(
      "insert into pending_sends (id, owner_email, account_email, payload, gmail_draft_id, status, created_at, decided_at) values ($1,$2,$3,'{}',$4,'sent',$5,$6)",
      [id, owner, inbox, draft, saved, sent],
    );
  }

  // The MCP receipt is duplicated by the newer durable receipt table.  It must
  // still be one saved and sent draft.  A direct composer draft has its own
  // receipt, and a draft saved in November but sent in December only counts as
  // sent this month.
  for (const [draft, runId, saved, sent] of [
    ["provider-mcp", "draft-mcp", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z"],
    ["provider-composer", "draft-composer", "2026-12-10T12:00:00Z", "2026-12-12T12:00:00Z"],
    ["provider-before", "draft-before", "2026-11-30T12:00:00Z", "2026-12-02T12:00:00Z"],
    ["provider-after", "draft-failed", "2027-01-01T00:00:00Z", null],
  ] as const) {
    await run(
      "insert into ai_draft_receipts (owner_email, account_email, draft_key, run_id, saved_at, sent_at) values ($1,$2,$3,$4,$5,$6)",
      [owner, inbox, key(draft), runId, saved, sent],
    );
  }

  // A different owner cannot affect this owner's metrics.
  await run(
    "insert into ai_draft_receipts (owner_email, account_email, draft_key, run_id, saved_at) values ('other@example.com',$1,$2,'other-run','2026-12-10T12:00:00Z')",
    [inbox, key("provider-other")],
  );

  const rows = await pg.query<Record<string, unknown>>(MONTH_IMPACT_FACTS_SQL, [owner, from, to]);
  assert.deepEqual(impactFacts(rows.rows[0]), {
    emailsReviewed: 15,
    suggestionsMade: 10,
    draftsGenerated: 2,
    draftsSaved: 3,
    draftsSent: 4,
  });
  await pg.close();
});
