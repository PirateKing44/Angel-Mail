import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DECIDE_ITEMS_SQL, EDIT_ITEM_SQL, EXPIRE_ITEMS_SQL, PROPOSAL_SCHEMA, PURGE_SQL, UNDO_ITEMS_SQL, allowedWithoutAsking, approveLabel, cleanItem, cleanPermissions, editItem, groupItems, proposalStatus, splitApprove, undoOf, type ProposalItem } from "../lib/propose.ts";

test("permission gate: nothing without asking by default; trash never; only the allowed kinds", () => {
  assert.equal(allowedWithoutAsking("read", []), false);
  assert.equal(allowedWithoutAsking("done", ["read", "star", "label"]), false, "archive always asks");
  assert.equal(allowedWithoutAsking("trash", ["read", "star", "label"]), false, "trash always asks");
  assert.equal(allowedWithoutAsking("unsubscribe", ["read", "star", "label"]), false);
  assert.equal(allowedWithoutAsking("remind", ["read", "star", "label"]), false);
  assert.equal(allowedWithoutAsking("unread", ["read"]), true);
  assert.equal(allowedWithoutAsking("unstar", ["star"]), true);
  assert.equal(allowedWithoutAsking("star", ["read"]), false);
  assert.equal(allowedWithoutAsking("label", ["label"]), true);
  assert.deepEqual(cleanPermissions(["read", "trash", "star", "read", 5]), ["read", "star"]);
  assert.deepEqual(cleanPermissions("read"), []);
});

test("items are checked: actions, times, labels, draft replies", () => {
  const when = (w: string) => (w === "tuesday 9am" ? Date.now() + 86400000 : w === "someday" ? null : w === "yesterday" ? Date.now() - 86400000 : undefined);
  assert.deepEqual(cleanItem({ thread_id: "t1", action: "done", reason: "  Newsletter   you never open " }, when), { threadId: "t1", action: "done", params: {}, reason: "Newsletter you never open" });
  const r = cleanItem({ thread_id: "t2", action: "remind", when: "tuesday 9am", condition: "regardless" }, when);
  assert.ok(typeof r !== "string" && typeof r.params.at === "number" && r.params.condition === "always");
  const s = cleanItem({ thread_id: "t2", action: "remind", when: "someday" }, when);
  assert.ok(typeof s !== "string" && s.params.at === null);
  assert.match(cleanItem({ thread_id: "t2", action: "remind", when: "blah" }, when) as string, /couldn't read/);
  assert.match(cleanItem({ thread_id: "t2", action: "remind", when: "yesterday" }, when) as string, /passed/);
  assert.match(cleanItem({ thread_id: "t3", action: "label" }, when) as string, /label/);
  assert.match(cleanItem({ thread_id: "t3", action: "label", label: "INBOX" }, when) as string, /system label/);
  assert.match(cleanItem({ thread_id: "t4", action: "draft_reply" }, when) as string, /review_id/);
  assert.match(cleanItem({ thread_id: "t5", action: "send" }, when) as string, /unknown action/);
  assert.match(cleanItem({ action: "done" }, when) as string, /thread_id/);
});

test("undo puts every action back; groups and proposal status", () => {
  assert.equal(undoOf("done"), "undone");
  assert.equal(undoOf("trash"), "untrash");
  assert.equal(undoOf("read"), "unread");
  assert.equal(undoOf("star"), "unstar");
  assert.equal(undoOf("unsubscribe"), "resubscribe");
  assert.equal(undoOf("remind"), "cancel_reminder");
  assert.equal(undoOf("label"), "unlabel");
  assert.equal(undoOf("draft_reply"), null);
  const item = (id: string, action: ProposalItem["action"], label?: string): ProposalItem => ({ id, threadId: id, action, params: label ? { label } : {}, reason: "", thread: { from: "", subject: "", snippet: "" }, status: "pending", result: null, decidedBy: null, decidedAt: null, included: true, proposed: null });
  const g = groupItems([item("a", "done"), item("b", "unsubscribe"), item("c", "done"), item("d", "label", "Receipts"), item("e", "label", "Clients")]);
  assert.deepEqual(g.map((x) => x.title), ["Archive 2 conversations", "Unsubscribe from 1 sender", "Label “Receipts”: 1 conversation", "Label “Clients”: 1 conversation"]);
  assert.equal(proposalStatus([{ status: "pending" }, { status: "applied" }]), "open");
  assert.equal(proposalStatus([{ status: "dismissed" }, { status: "applied" }]), "done");
  assert.equal(proposalStatus([{ status: "dismissed" }]), "dismissed");
});

test("an item is approved once, dismissed items can't be approved, undo only once and only applied ones", async () => {
  const pg = new PGlite();
  await pg.exec("create table api_tokens (id text primary key);" + PROPOSAL_SCHEMA);
  await pg.query("insert into agent_proposals (id, owner_email, account_email) values ('p1', 'alex', 'alex'), ('p2', 'other', 'other')");
  for (const [id, pid] of [["i1", "p1"], ["i2", "p1"], ["i3", "p1"], ["x1", "p2"]]) await pg.query("insert into agent_proposal_items (id, proposal_id, thread_id, action) values ($1, $2, 't', 'done')", [id, pid]);
  const decide = (ids: string[], status: string, owner = "alex") => pg.query<{ id: string }>(DECIDE_ITEMS_SQL, [owner, ids, status, "Alex"]).then((r) => r.rows.map((x) => x.id).sort());
  const both = await Promise.all([decide(["i1", "i2"], "approved"), decide(["i1", "i2"], "approved")]);
  assert.deepEqual([...both[0], ...both[1]].sort(), ["i1", "i2"], "each item claimed by exactly one of the two");
  assert.deepEqual(await decide(["i3"], "dismissed"), ["i3"]);
  assert.deepEqual(await decide(["i3"], "approved"), [], "a dismissed item stays dismissed");
  assert.deepEqual(await decide(["x1"], "approved"), [], "another owner's item");
  await pg.query("update agent_proposal_items set status = 'applied' where id in ('i1', 'i2')");
  const undo = (ids: string[]) => pg.query<{ id: string }>(UNDO_ITEMS_SQL, ["alex", ids]).then((r) => r.rows.map((x) => x.id).sort());
  assert.deepEqual(await undo(["i1", "i2", "i3"]), ["i1", "i2"]);
  assert.deepEqual(await undo(["i1", "i2"]), [], "undone once");
});

const it = (id: string, over: Partial<ProposalItem> = {}): ProposalItem => ({
  id,
  threadId: `t-${id}`,
  action: "done",
  params: {},
  reason: "",
  thread: { from: "", subject: "", snippet: "" },
  status: "pending",
  result: null,
  decidedBy: null,
  decidedAt: null,
  included: true,
  proposed: null,
  ...over,
});
const when = (w: string) => (w === "tomorrow" ? Date.now() + 86400000 : w === "someday" ? null : w === "yesterday" ? Date.now() - 86400000 : undefined);

test("reply items need text; the reply's text is cleaned and capped", () => {
  assert.match(cleanItem({ thread_id: "t", action: "reply" }, when) as string, /body/);
  const r = cleanItem({ thread_id: "t", action: "reply", body: "  Hi Sam,\r\n\r\nSounds good.   \n" }, when);
  assert.ok(typeof r !== "string" && r.params.body === "Hi Sam,\n\nSounds good.");
  const long = cleanItem({ thread_id: "t", action: "reply", body: "x".repeat(9000) }, when);
  assert.ok(typeof long !== "string" && long.params.body!.length === 5000);
  assert.equal(undoOf("reply"), "discard_draft");
});

test("toggle and edit: switch, change action, keep or replace params, only while waiting", () => {
  const done = it("a");
  assert.deepEqual(editItem(done, { included: false }, when), { action: "done", params: {}, included: false });
  const r = editItem(done, { action: "remind", when: "tomorrow" }, when);
  assert.ok(typeof r !== "string" && r.action === "remind" && typeof r.params.at === "number" && r.included);
  assert.match(editItem(done, { action: "remind" }, when) as string, /needs a time/);
  assert.match(editItem(done, { action: "remind", when: "yesterday" }, when) as string, /passed/);
  assert.match(editItem(done, { action: "remind", when: "blah" }, when) as string, /couldn't read/);
  assert.deepEqual(editItem(done, { action: "remind", at: null }, when), { action: "remind", params: { at: null }, included: true });
  assert.match(editItem(done, { action: "trash" }, when) as string, /can't change/, "trash isn't on the menu");
  assert.match(editItem(done, { action: "label" }, when) as string, /label/);
  assert.deepEqual(editItem(done, { action: "label", label: "Receipts" }, when), { action: "label", params: { label: "Receipts" }, included: true });
  // A reply keeps its text when only the switch changes, and takes new text.
  const reply = it("r", { action: "reply", params: { body: "Hi" } });
  assert.deepEqual(editItem(reply, { included: false }, when), { action: "reply", params: { body: "Hi" }, included: false });
  assert.deepEqual(editItem(reply, { body: "Hi Sam, yes." }, when), { action: "reply", params: { body: "Hi Sam, yes." }, included: true });
  assert.deepEqual(editItem(done, { action: "reply" }, when), { action: "reply", params: { body: "" }, included: true }, "switching to Reply starts empty");
  // A reminder keeps its time when it's switched off and on.
  const rem = it("m", { action: "remind", params: { at: 123_000_000_000_000, condition: "always" } });
  assert.deepEqual(editItem(rem, { included: false }, when), { action: "remind", params: { at: 123_000_000_000_000, condition: "always" }, included: false });
  assert.match(editItem(it("d", { status: "applied" }), { included: false }, when) as string, /already decided/);
});

test("approve-selected: only the items that are on run, the rest are turned down; the button says so", () => {
  const items = [it("a"), it("b", { included: false }), it("c"), it("d", { status: "dismissed" }), it("e", { action: "reply", params: { body: "" } }), it("f", { action: "reply", params: { body: "Yes" } })];
  assert.deepEqual(splitApprove(items), { approve: ["a", "c", "f"], dismiss: ["b", "e"] }, "an empty reply can't be approved");
  assert.equal(approveLabel(items), "Approve 3 of 5");
  assert.equal(approveLabel([it("a"), it("b")]), "Approve all 2");
  assert.equal(approveLabel([it("a")]), "Approve");
  assert.equal(approveLabel([it("a", { included: false })]), "Nothing to approve");
  assert.equal(proposalStatus([{ status: "expired" }, { status: "dismissed" }]), "expired");
  assert.equal(proposalStatus([{ status: "expired" }, { status: "applied" }]), "done");
});

test("edits are stored once per waiting item, remember what the agent first proposed; expiry and the 30-day purge", async () => {
  const pg = new PGlite();
  await pg.exec("create table api_tokens (id text primary key);" + PROPOSAL_SCHEMA);
  await pg.query("insert into agent_proposals (id, owner_email, account_email) values ('p1', 'alex', 'alex'), ('p2', 'other', 'other')");
  for (const [id, pid, status] of [["i1", "p1", "pending"], ["i2", "p1", "applied"], ["x1", "p2", "pending"]])
    await pg.query("insert into agent_proposal_items (id, proposal_id, thread_id, action, status) values ($1, $2, 't', 'done', $3)", [id, pid, status]);
  // $6 is the agent's original when this edit changes it (lib/proposals.ts compares, since the stored
  // params are ciphertext), else null.
  const edit = (id: string, action: string, params: object, included: boolean, owner = "alex", original: object | null = null) =>
    pg
      .query<{ action: string; included: boolean; proposed: { action: string } | null }>(EDIT_ITEM_SQL, [owner, id, action, JSON.stringify(params), included, original && JSON.stringify(original)])
      .then((r) => r.rows);
  // Switching off alone keeps no "proposed" (the action didn't change).
  let r = await edit("i1", "done", {}, false);
  assert.equal(r[0].included, false);
  assert.equal(r[0].proposed, null);
  r = await edit("i1", "remind", { at: 1 }, true, "alex", { action: "done", params: {} });
  assert.equal(r[0].action, "remind");
  assert.equal(r[0].proposed!.action, "done");
  r = await edit("i1", "reply", { body: "Hi" }, true, "alex", { action: "remind", params: { at: 1 } });
  assert.equal(r[0].proposed!.action, "done", "still the agent's original");
  assert.deepEqual(await edit("i2", "remind", {}, true), [], "a decided item can't change");
  assert.deepEqual(await edit("x1", "remind", {}, true), [], "another owner's item");

  // A batch left open past the expiry: its waiting items expire, decided ones stay.
  await pg.query("update agent_proposals set created_at = now() - interval '8 days' where id = 'p1'");
  assert.equal((await pg.query(EXPIRE_ITEMS_SQL, [7, "other"])).rows.length, 0, "scoped to one owner");
  const exp = await pg.query<{ proposal_id: string }>(EXPIRE_ITEMS_SQL, [7, "alex"]);
  assert.deepEqual(exp.rows.map((x) => x.proposal_id), ["p1"]);
  const st = await pg.query<{ id: string; status: string }>("select id, status from agent_proposal_items where proposal_id = 'p1' order by id");
  assert.deepEqual(st.rows, [{ id: "i1", status: "expired" }, { id: "i2", status: "applied" }]);
  assert.equal((await pg.query(EXPIRE_ITEMS_SQL, [7, null])).rows.length, 0, "once");

  // History: decided batches are kept 30 days, open ones never purged.
  await pg.query("update agent_proposals set status = 'done', decided_at = now() - interval '31 days' where id = 'p1'");
  await pg.query("update agent_proposals set created_at = now() - interval '40 days' where id = 'p2'");
  assert.equal((await pg.query(PURGE_SQL, [30, "other"])).rows.length, 0, "scoped to one owner");
  const gone = await pg.query<{ id: string }>(PURGE_SQL, [30, null]);
  assert.deepEqual(gone.rows.map((x) => x.id), ["p1"]);
  assert.equal((await pg.query("select 1 from agent_proposal_items where proposal_id = 'p1'")).rows.length, 0, "items go with the batch");
  assert.equal((await pg.query("select 1 from agent_proposals where id = 'p2'")).rows.length, 1, "an open batch stays");
});
