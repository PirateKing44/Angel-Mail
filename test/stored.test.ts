import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import { CLAIM_SQL, REVISE_SQL } from "../lib/queue.ts";
import { EDIT_ITEM_SQL } from "../lib/propose.ts";
import { CLAIM_FINISH_SQL, CLAIM_NEXT_SQL, SETTLE_SQL } from "../lib/jobs.ts";
import { profileSetSql } from "../lib/habits.ts";
import { encrypt, keyIdOf, keyringFrom } from "../lib/crypt.ts";
import { SEALED_TABLES, accessIn, accessOut, itemIn, itemOut, jobIn, jobOut, openRow, pendingIn, pendingOut, profileIn, profileOut, rekeyOwner } from "../lib/stored.ts";
import { DATA_TABLES } from "../lib/datamap.ts";

// A sample email whose words must never be found in a row as stored.
const SECRET = "the-purchase-price-is-4.2-million";
const mail = { to: [{ name: "Jane", email: "jane@client.com" }], cc: [], subject: `Re: ${SECRET}`, html: `<p>Hi Jane, ${SECRET}.</p>` };
const SESSION = "a-session-secret-of-more-than-32-characters";
const k1 = randomBytes(32).toString("base64");
const k2 = randomBytes(32).toString("base64");
const ring = keyringFrom({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION, ENCRYPTION_KEY: `k1:${k1}` });

async function db() {
  const pg = new PGlite();
  await migrate(pg);
  const run = async (text: string, params: unknown[] = []) => (await pg.query<Record<string, unknown>>(text, params)).rows;
  return { pg, run };
}

// Nothing of the sample is left anywhere in the row as Postgres holds it.
async function clear(run: (t: string, p?: unknown[]) => Promise<Record<string, unknown>[]>, table: string) {
  const rows = await run(`select t::text as raw from ${table} t`);
  assert.ok(rows.length > 0, `${table} has rows`);
  for (const r of rows) assert.ok(!String(r.raw).includes(SECRET), `${table} holds the sample in the clear: ${String(r.raw).slice(0, 200)}`);
}

test("pending_sends: the email, its versions, Alex's edits and note are stored encrypted and read back", async () => {
  const { run } = await db();
  await run(
    `insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, token_id) values ('p1', 'alex', 'alex', $1::jsonb, 'Claude', 'draft', 'tok')`,
    [pendingIn.mail(mail, ring)],
  );
  // Alex sends it back with a note (CLAIM_SQL), the agent revises it (REVISE_SQL appends to history).
  await run(CLAIM_SQL, ["alex", "p1", "returned", "page", "0", pendingIn.note(`mention ${SECRET}`, ring)]);
  const v2 = { ...mail, html: `<p>Version two, ${SECRET}.</p>` };
  const entry = { version: 1, mail, status: "returned", note: `mention ${SECRET}`, at: 1 };
  await run(REVISE_SQL, ["alex", "p1", "tok", pendingIn.mail(v2, ring), pendingIn.history([entry], ring), null]);
  // Sent with his edits: final_payload and review_diff.
  const diff = { edited: true, summary: "you changed 1 paragraph", paragraphs: [{ before: SECRET, after: "x" }] };
  await run("update pending_sends set status = 'sent', final_payload = $2::jsonb, review_diff = $3::jsonb where id = $1", ["p1", pendingIn.mail(v2, ring), pendingIn.json(diff, ring)]);
  await clear(run, "pending_sends");

  const [row] = await run("select * from pending_sends where id = 'p1'");
  const o = pendingOut<typeof mail, typeof diff, typeof entry>(row as never, ring);
  assert.deepEqual(o.mail, v2);
  assert.deepEqual(o.finalMail, v2);
  assert.deepEqual(o.diff, diff);
  assert.deepEqual(o.history, [entry]);
  assert.equal(o.note, "", "REVISE_SQL clears the note");
  assert.equal(row.version, 2);

  // A row written before F.5 (plain jsonb and note) still reads.
  await run(
    `insert into pending_sends (id, owner_email, account_email, payload, requested_by, note, history) values ('old', 'alex', 'alex', $1::jsonb, 'x', 'plain note', $2::jsonb)`,
    [JSON.stringify(mail), JSON.stringify([entry])],
  );
  const old = pendingOut<typeof mail, unknown, typeof entry>((await run("select * from pending_sends where id = 'old'"))[0] as never, ring);
  assert.deepEqual(old.mail, mail);
  assert.deepEqual(old.history, [entry]);
  assert.equal(old.note, "plain note");
  // And a revision of it appends a sealed entry after the plain one.
  await run("update pending_sends set token_id = 'tok' where id = 'old'");
  await run(REVISE_SQL, ["alex", "old", "tok", pendingIn.mail(v2, ring), pendingIn.history([{ ...entry, version: 2 }], ring), null]);
  const after = pendingOut<typeof mail, unknown, typeof entry>((await run("select * from pending_sends where id = 'old'"))[0] as never, ring);
  assert.deepEqual(after.history.map((h) => h.version), [1, 2]);
});

test("agent_proposal_items: params (a reply's text), the snapshot and the agent's original are encrypted", async () => {
  const { run } = await db();
  await run("insert into agent_proposals (id, owner_email, account_email) values ('p', 'alex', 'alex')");
  const params = { body: `Thanks Jane, ${SECRET} works.` };
  const thread = { from: "Jane", fromEmail: "jane@client.com", subject: SECRET, snippet: `about ${SECRET}` };
  await run("insert into agent_proposal_items (id, proposal_id, thread_id, action, params, thread) values ('i', 'p', 't', 'reply', $1::jsonb, $2::jsonb)", [
    itemIn.json(params, ring),
    itemIn.json(thread, ring),
  ]);
  // Alex edits the reply: the agent's original goes in `proposed` once (lib/proposals.ts passes it).
  const edited = { body: `Edited, ${SECRET}.` };
  await run(EDIT_ITEM_SQL, ["alex", "i", "reply", itemIn.json(edited, ring), true, itemIn.json({ action: "reply", params }, ring)]);
  await run(EDIT_ITEM_SQL, ["alex", "i", "reply", itemIn.json(edited, ring), false, null]);
  await clear(run, "agent_proposal_items");
  const [row] = await run("select * from agent_proposal_items where id = 'i'");
  const o = itemOut<typeof params, typeof thread, { action: string; params: typeof params }>(row, ring);
  assert.deepEqual(o.params, edited);
  assert.deepEqual(o.thread, thread);
  assert.deepEqual(o.proposed, { action: "reply", params });
  assert.equal(row.included, false);
});

test("ai_jobs: the prompt, meta and the answer are encrypted; settling still drops the mail", async () => {
  const { run } = await db();
  const input = { system: "s", prompt: `Write back: ${SECRET}`, schema: {}, model: "m", timeoutMs: 1 };
  const meta = { candidates: [{ id: "t", text: SECRET }] };
  await run("insert into ai_jobs (id, owner_email, account_email, skill, input, meta) values ('j', 'alex', 'alex', 'draft', $1::jsonb, $2::jsonb)", [jobIn.json(input, ring), jobIn.json(meta, ring)]);
  await clear(run, "ai_jobs");
  const [claimed] = await run(CLAIM_NEXT_SQL, ["alex", "w", ["draft"]]);
  assert.deepEqual(jobOut(claimed.input, ring), input);
  const [fin] = await run(CLAIM_FINISH_SQL, ["j", "w"]);
  assert.deepEqual(jobOut(fin.meta, ring), meta);
  await run(SETTLE_SQL, ["j", "done", jobIn.json({ text: SECRET }, ring), null]);
  await clear(run, "ai_jobs");
  const [row] = await run("select input, meta, result from ai_jobs where id = 'j'");
  assert.deepEqual(row.input, {});
  assert.deepEqual(jobOut(row.result, ring), { text: SECRET });
});

test("mail_profile: each key is encrypted on its own and the upsert still merges one key", async () => {
  const { run } = await db();
  const identity = { summary: `Owner, ${SECRET}`, style: "short" };
  const voice = { text: `I write like ${SECRET}`, at: 1 };
  await run(profileSetSql("identity"), ["alex", "alex", profileIn(identity, ring)]);
  await run(profileSetSql("voice"), ["alex", "alex", profileIn(voice, ring)]);
  // A persona saved before F.5, in the clear, sits beside them.
  await run("update mail_profile set profile = profile || jsonb_build_object('persona', $1::jsonb)", [JSON.stringify({ name: "Alex", about: "" })]);
  await clear(run, "mail_profile");
  const [row] = await run("select profile, version from mail_profile");
  assert.deepEqual(profileOut(row.profile, ring), { identity, voice, persona: { name: "Alex", about: "" } });
  assert.equal(row.version, 2);
});

test("re-key: one owner's rows move to the newest key, plain ones get encrypted, others' rows are left; dry run only counts", async () => {
  const { run } = await db();
  const both = keyringFrom({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION, ENCRYPTION_KEY: `k2:${k2},k1:${k1}` });
  const s0 = keyringFrom({ GOOGLE_CLIENT_ID: "id", SESSION_SECRET: SESSION });
  await run("insert into account_links (owner_email, account_email) values ('alex', 'work@x.com')");
  await run("insert into google_accounts (email, refresh_token_enc, access_token) values ('alex', $1, 'ya29.plain'), ('work@x.com', $2, null), ('other', $3, null)", [
    encrypt("r1", s0),
    encrypt("r2", ring),
    encrypt("r3", ring),
  ]);
  await run("insert into pending_sends (id, owner_email, account_email, payload, requested_by, note, history) values ('a', 'alex', 'alex', $1::jsonb, 'x', 'old note', $2::jsonb), ('b', 'other', 'other', $1::jsonb, 'x', '', '[]')", [
    JSON.stringify(mail),
    JSON.stringify([{ version: 1, mail }]),
  ]);
  await run("insert into mail_profile (owner_email, account_email, profile) values ('alex', 'alex', $1::jsonb)", [JSON.stringify({ voice: { text: SECRET }, identity: JSON.parse(profileIn({ s: 1 }, ring)) })]);

  const dry = await rekeyOwner(run, "alex", { dryRun: true, ring: both });
  assert.equal(dry.changed, 0);
  assert.equal(dry.current, "k2");
  // s0: Alex's refresh token; k1: the linked inbox's token and the identity; plain: the access token,
  // the payload, the note, the history entry and the voice.
  assert.deepEqual(dry.values, { s0: 1, plain: 5, k1: 2 });
  assert.equal(dry.pending, 8);

  const r = await rekeyOwner(run, "alex", { ring: both });
  assert.equal(r.done, true);
  assert.equal(r.changed, 8);
  assert.equal(r.pending, 0);
  assert.deepEqual((await rekeyOwner(run, "alex", { dryRun: true, ring: both })).values, { k2: 8 });
  assert.equal((await rekeyOwner(run, "alex", { ring: both })).changed, 0, "twice changes nothing");

  // Everything still reads, and only with the new key once k1 is dropped.
  const onlyK2 = keyringFrom({ GOOGLE_CLIENT_ID: "id", ENCRYPTION_KEY: `k2:${k2}` });
  const [a] = await run("select * from pending_sends where id = 'a'");
  const o = pendingOut<typeof mail, unknown, { mail: typeof mail }>(a as never, onlyK2);
  assert.deepEqual(o.mail, mail);
  assert.deepEqual(o.history[0].mail, mail);
  assert.equal(o.note, "old note");
  const g = await run("select email, refresh_token_enc, access_token from google_accounts order by email");
  assert.equal(accessOut(g[0].access_token as string, onlyK2), "ya29.plain");
  assert.equal(keyIdOf(g[1].refresh_token_enc), "k1", "another owner's inbox is left as it was");
  assert.equal(keyIdOf(g[2].refresh_token_enc), "k2", "a linked inbox moves");
  const [b] = await run("select payload from pending_sends where id = 'b'");
  assert.deepEqual(b.payload, mail, "another owner's row is untouched");
  assert.deepEqual(profileOut((await run("select profile from mail_profile"))[0].profile, onlyK2), { voice: { text: SECRET }, identity: { s: 1 } });
  await clear(run, "mail_profile");

  // Out of time: says so, and the next run carries on.
  assert.equal((await rekeyOwner(run, "alex", { ring, budgetMs: -1 })).done, false);
});

test("every sealed table is in the data map, and the owner's export opens what it can", () => {
  for (const t of SEALED_TABLES) {
    const d = DATA_TABLES.find((x) => x.table === t.table);
    assert.ok(d, `${t.table} in lib/datamap.ts`);
  }
  const row = { id: "p1", payload: JSON.parse(pendingIn.mail(mail, ring)), note: pendingIn.note("n", ring), history: JSON.parse(pendingIn.history([{ v: 1 }], ring)) };
  assert.deepEqual(openRow("pending_sends", row, ring), { id: "p1", payload: mail, note: "n", history: [{ v: 1 }] });
  assert.equal(openRow("google_accounts", { email: "a" }, ring).email, "a", "omitted token columns aren't there to open");
  assert.equal(accessOut(accessIn("ya29.x", ring), ring), "ya29.x");
});
