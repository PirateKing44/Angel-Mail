import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import { draftEvent } from "../lib/draftreceipt.ts";

test("only completed AI writes in the right inbox get distinct, content-free save and send events", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await migrate(pg);
  await pg.exec(`insert into skill_outcomes (id, owner_email, account_email, skill, engine, status) values
    ('one', 'owner','box','draft','gateway','ok'),
    ('two', 'owner','box','draft','gateway','ok'),
    ('three', 'owner','box','draft','gateway','ok'),
    ('failed', 'owner','box','draft','gateway','failed'),
    ('other', 'owner','box','voice','gateway','ok')`);
  const record = async (...args: Parameters<typeof draftEvent>) => {
    const event = draftEvent(...args);
    if (event) await pg.query(event.sql, event.params);
  };
  const rows = async () => (await pg.query<{run_id: string; draft_key: string; saved_at: Date | null; sent_at: Date | null}>("select run_id, draft_key, saved_at, sent_at from ai_draft_receipts order by run_id")).rows;
  assert.equal(draftEvent("owner", "box", undefined, "manual", false), null);
  await record("owner", "box", "failed", "bad", false);
  await record("owner", "box", "other", "bad", false);
  await record("stranger", "box", "one", "bad", false);
  await record("owner", "other", "one", "bad", false);
  await record("owner", "box", undefined, "manual", true);
  assert.deepEqual(await rows(), []);
  await record("owner", "box", "one", "provider-id", false);
  const [first] = await rows();
  assert.match(String(first.draft_key), /^[0-9a-f]{64}$/);
  assert.ok(first.saved_at);
  assert.equal(first.sent_at, null);
  await record("owner", "box", "one", "provider-id", false);
  await record("owner", "box", "two", "provider-id", false);
  await record("owner", "other", undefined, "provider-id", true);
  assert.deepEqual(await rows(), [first]);
  await record("owner", "box", undefined, "provider-id", true);
  const [sent] = await rows();
  assert.ok(sent.sent_at);
  await record("owner", "box", "two", "provider-id", true);
  assert.deepEqual(await rows(), [sent]);
  await record("owner", "box", "three", undefined, true);
  await record("owner", "box", "three", undefined, true);
  const result = await rows();
  assert.equal(result.length, 2);
  assert.equal(result[1].saved_at, null);
  assert.ok(result[1].sent_at);
});
