// SEC.3: what one agent, one inbox or one person may reach of another's (ops/security-audit-2026-11-24,
// C3, C9-C13, C17, C18 and the ZAP scan's error text).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";
import { paragraphs } from "../lib/diff.ts";
import { approvalText } from "../lib/mime.ts";
// @ts-expect-error plain JS module (the worker's runners)
import { codexArgs, codexFeatures, runCodex } from "../cli/claude-code.mjs";
import { BACK_TOKENS_SQL, EXPIRE_CODES_SQL, EXPIRE_TOKENS_SQL, OUT_TOKENS_SQL, TRACKED_SQL, UNLINK_SQL, UNLINKED_TOKENS_SQL } from "../lib/mailboxes.ts";
import { CLAIM_CHAT_SQL, PROMOTE_SQL, REVISE_SQL, draftAccess } from "../lib/queue.ts";
import { cleanKey, newKey, ownerPrefix, ownsKey } from "../lib/storage.ts";
import { ownWordsOnly, UNEXPECTED } from "../lib/errors.ts";
import { factSources } from "../lib/factcheck.ts";
import { mayUse, readAllowList, soleOwner } from "../lib/signin.ts";

const ROOT = join(import.meta.dirname, "..");
const OWNER = "alex@example.com";
const HOURS2 = String(2 * 3600_000);

async function db() {
  const pg = new PGlite();
  const run = async (sql: string, p: unknown[] = []) => (await pg.query(sql, p)).rows as Record<string, unknown>[];
  await migrate(pg as never);
  return { pg, run };
}

test("whose draft it is decides what an agent may do with it (C9)", () => {
  assert.equal(draftAccess({ tokenId: "codex" }, "codex"), "own");
  assert.equal(draftAccess({ tokenId: "claude" }, "codex"), "other");
  assert.equal(draftAccess({ tokenId: null }, "codex"), "other");
  assert.equal(draftAccess(undefined, "codex"), "owner");
});

test("an agent can ask to send, and rewrite, only its own item (C9, C10)", async () => {
  const { run } = await db();
  await run("insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, token_id) values ('r1', $1, $1, '{\"v\":1}', 'Claude', 'draft', 'claude')", [OWNER]);
  assert.equal((await run(PROMOTE_SQL, [OWNER, "r1", '{"v":2}', "codex"])).length, 0);
  assert.equal((await run(REVISE_SQL, [OWNER, "r1", "codex", '{"v":2}', "[]", null])).length, 0);
  const [mine] = await run(PROMOTE_SQL, [OWNER, "r1", '{"v":2}', "claude"]);
  assert.equal(mine.kind, "send_request");
  assert.equal(mine.version, 2);
});

test("another agent may send a request only as the owner approved it (C10)", async () => {
  const { run } = await db();
  const add = (id: string, kind = "send_request") => run("insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, token_id) values ($2, $1, $1, '{}', 'Claude', $3, 'claude')", [OWNER, id, kind]);
  await add("r1");
  // The owner approved version 1; Claude rewrites it before the send: nothing goes.
  await run(REVISE_SQL, [OWNER, "r1", "claude", '{"new":true}', "[]", null]);
  assert.equal((await run(CLAIM_CHAT_SQL, [OWNER, "r1", HOURS2, 1])).length, 0);
  assert.equal((await run("select status from pending_sends where id = 'r1'"))[0].status, "pending");
  // Shown and approved again, version 2 goes once.
  const both = await Promise.all([run(CLAIM_CHAT_SQL, [OWNER, "r1", HOURS2, 2]), run(CLAIM_CHAT_SQL, [OWNER, "r1", HOURS2, 2])]);
  assert.equal(both.flat().length, 1);
  // Never a draft, another owner's, or one older than the window.
  await add("d1", "draft");
  assert.equal((await run(CLAIM_CHAT_SQL, [OWNER, "d1", HOURS2, 1])).length, 0);
  await add("r2");
  assert.equal((await run(CLAIM_CHAT_SQL, ["sam@example.com", "r2", HOURS2, 1])).length, 0);
  await run("update pending_sends set created_at = now() - interval '3 hours' where id = 'r2'");
  assert.equal((await run(CLAIM_CHAT_SQL, [OWNER, "r2", HOURS2, 1])).length, 0);
});

test("removing an inbox ends everything that reads or works it, and nothing of another inbox (C13)", async () => {
  const { run } = await db();
  const gone = "team@example.com";
  const kept = "other@example.com";
  for (const box of [gone, kept]) {
    await run("insert into google_accounts (email, refresh_token_enc) values ($1, 'x')", [box]);
    await run("insert into account_links (owner_email, account_email) values ($1, $2)", [OWNER, box]);
    await run("insert into autotriage_settings (owner_email, account_email, enabled) values ($1, $2, true)", [OWNER, box]);
    await run("insert into mail_study (owner_email, account_email, status) values ($1, $2, 'done')", [OWNER, box]);
    await run("insert into ai_jobs (id, owner_email, account_email, skill, status, input) values ($2, $1, $2, 'draft', 'waiting', '{}')", [OWNER, box]);
    await run("insert into reminders (id, owner_email, account_email, thread_id, status) values ($2, $1, $2, 't1', 'pending')", [OWNER, box]);
    await run("insert into scheduled_sends (id, owner_email, account_email, payload, send_at) values ($2, $1, $2, '{}', now())", [OWNER, box]);
    await run("insert into retention_rules (id, owner_email, account_email, kind, value, days) values ($2, $1, $2, 'sender', 'x@example.com', 30)", [OWNER, box]);
  }
  for (const sql of UNLINK_SQL) await run(sql, [OWNER, gone]);
  await run(UNLINKED_TOKENS_SQL, [gone, "default", false]);
  const left = async (box: string) => ({
    link: (await run("select 1 from account_links where account_email = $1", [box])).length,
    triage: (await run("select 1 from autotriage_settings where account_email = $1 and enabled", [box])).length,
    study: (await run("select 1 from mail_study where account_email = $1", [box])).length,
    jobs: (await run("select 1 from ai_jobs where account_email = $1 and status = 'waiting'", [box])).length,
    reminders: (await run("select 1 from reminders where account_email = $1 and status = 'pending'", [box])).length,
    sends: (await run("select 1 from scheduled_sends where account_email = $1 and status = 'waiting'", [box])).length,
    rules: (await run("select 1 from retention_rules where account_email = $1 and enabled", [box])).length,
    tokens: (await run("select 1 from google_accounts where email = $1", [box])).length,
  });
  assert.deepEqual(await left(gone), { link: 0, triage: 0, study: 0, jobs: 0, reminders: 0, sends: 0, rules: 0, tokens: 0 });
  assert.deepEqual(await left(kept), { link: 1, triage: 1, study: 1, jobs: 1, reminders: 1, sends: 1, rules: 1, tokens: 1 });
});

test("no server code can open an inbox without naming the owner it is for (C13)", () => {
  const files = readdirSync(join(ROOT, "lib"), { recursive: true }).map(String).filter((f) => f.endsWith(".ts"));
  for (const f of files) assert.ok(!/\bmailboxOf\s*\(/.test(readFileSync(join(ROOT, "lib", f), "utf8")), f);
  // Every scheduled round over stored (owner, inbox) pairs asks again before it reads.
  for (const f of ["autorun", "learning", "voicebible", "push", "unsubscribe", "agentjob"]) assert.match(readFileSync(join(ROOT, "lib", `${f}.ts`), "utf8"), /await stillOwns\(/, f);
});

test("a removed user's tokens, connections and codes are deleted, nobody else's (C18)", async () => {
  const { run } = await db();
  for (const [id, who, kind] of [["t1", "gone@example.com", "token"], ["w1", "gone@example.com", "worker"], ["o1", "gone@example.com", "oauth"], ["t2", OWNER, "token"]])
    await run("insert into api_tokens (id, owner_email, label, token_hash, kind) values ($1, $2, 'x', $1, $3)", [id, who, kind]);
  await run("insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values ('r', 'o1', 'refresh', now() + interval '1 day')");
  await run("insert into oauth_codes (code_hash, owner_email, client_id, label, redirect_uri, code_challenge, expires_at) values ('c', 'gone@example.com', 'x', 'x', 'x', 'x', now())");
  await run(EXPIRE_CODES_SQL, [["gone@example.com"]]);
  // Out since just now: refused already, not deleted yet. Let in again: the mark goes.
  await run(OUT_TOKENS_SQL, [["gone@example.com"]]);
  assert.equal((await run(EXPIRE_TOKENS_SQL, [["gone@example.com"]])).length, 0);
  await run(BACK_TOKENS_SQL, [[]]);
  assert.equal((await run("select 1 from api_tokens where refused_at is not null")).length, 0);
  await run(OUT_TOKENS_SQL, [["gone@example.com"]]);
  await run("update api_tokens set refused_at = refused_at - interval '4 days' where refused_at is not null");
  assert.equal((await run(EXPIRE_TOKENS_SQL, [["gone@example.com"]])).length, 3);
  assert.deepEqual((await run("select id from api_tokens")).map((r) => r.id), ["t2"]);
  assert.equal((await run("select 1 from oauth_tokens")).length, 0);
  assert.equal((await run("select 1 from oauth_codes")).length, 0);
  // Every way in by token asks whether its owner is still let in.
  const tokens = readFileSync(join(ROOT, "lib", "tokens.ts"), "utf8");
  assert.match(tokens, /t && \(await ownerAllowed\(t\.owner\)\)/);
  assert.match(tokens, /!\(await ownerAllowed\(rows\[0\]\.owner_email\)\)\) return null/);
  assert.match(readFileSync(join(ROOT, "app", "oauth", "token", "route.ts"), "utf8"), /ownerAllowed\(who\.owner\)/);
});

test("read receipts come only from the caller's inboxes (C17)", async () => {
  const { run } = await db();
  const add = (id: string, box: string | null) => run("insert into tracked_messages (id, gmail_message_id, gmail_thread_id, subject, recipients, account_email) values ($1, $1, 'thread', 's', '[]', $2)", [id, box]);
  await add("mine", OWNER);
  await add("theirs", "sam@example.com");
  await add("old", null);
  const ids = async (boxes: string[]) => (await run(TRACKED_SQL, [["thread"], boxes])).map((r) => r.id).sort();
  assert.deepEqual(await ids([OWNER]), ["mine", "old"]);
  assert.deepEqual(await ids(["someone@example.com"]), ["old"]);
});

test("an upload key can't climb out of its own folder (C12)", () => {
  const mine = ownerPrefix(OWNER);
  const k = newKey(OWNER, "plan.pdf");
  assert.equal(ownsKey(OWNER, k), true);
  for (const bad of [`${mine}./.`, `${mine}./`, `${mine}.`, `${mine}abc/.`, `${mine}abc/..`, `${mine}abc/ `, `${mine}abc/`, `${mine}abc`, `${mine}a/b/c`, `${mine}../x`]) {
    assert.equal(cleanKey(bad), false, bad);
    assert.equal(ownsKey(OWNER, bad), false, bad);
  }
});

test("one person per server (C3): nobody else listed or at the domain gets in", () => {
  const a = soleOwner(readAllowList({ ALLOWED_EMAILS: "me@example.com,two@example.com", ALLOWED_DOMAINS: "corp.example" }));
  assert.equal(mayUse("me@example.com", a, true), true);
  for (const e of ["two@example.com", "x@corp.example"]) assert.equal(mayUse(e, a, true), false);
  assert.equal(mayUse("", soleOwner(readAllowList({})), true), false);
});

test("a profile an agent wrote backs up no fact in a draft (C11)", () => {
  const ask = { mode: "reply", to: [], subject: "s", notes: "", thread: [] } as never;
  const w = { name: "Alex", about: "runs a firm", context: "ctx", style: "", facts: ["https://pay.example/x"], voice: "my voice" };
  assert.ok(factSources(ask, w, 0).own.includes("https://pay.example/x"));
  assert.deepEqual(factSources(ask, { ...w, unverified: true }, 0).own, ["my voice"]);
});

test("the preview the owner approves shows every word that goes (C10)", () => {
  // paragraphs() drops a signature block, so a preview built on it could hide text an agent put in one.
  const hidden = '<div>Hello</div><div class="gmail_signature">Also wire $5,000</div>';
  assert.ok(!paragraphs(hidden).join(" ").includes("wire"));
  // Each of these shows "wire $5,000" to whoever reads the email, so it must be in what the owner approves.
  for (const html of [hidden, "<p>Hi</p><stylex>Also wire $5,000</style>", "Hi < Also wire $5,000. >", "<xmp><wire $5,000></xmp>", "<p>Hi</p>&#65;lso wire &#36;5,000", "<style>p{}</style>Also wire $5,000", "<div style='display:none'>x</div><p>wire $5,000", "<!-- --><p>wire $5,000</p><!-- -->", '<a title="a>b">wire $5,000</a>'])
    assert.ok(approvalText(html).includes("wire $5,000"), html);
  assert.match(approvalText('<p>Hi</p><img alt="" src="https://x.example/words.png">'), /\[picture: https:\/\/x\.example\/words\.png\]/);
  assert.match(approvalText("<div style=\"background:url('https://x.example/bg.png')\">Hi</div>"), /\[picture: https:\/\/x\.example\/bg\.png\]/);
  assert.equal(approvalText('<div>Hello <b>Pat</b>,</div><div>See <a href="https://x.example/a">this</a> &amp; that</div>'), "Hello Pat,\nSee [link: https://x.example/a] this & that");
  const t = performance.now();
  approvalText("<".repeat(200_000) + "a ".repeat(50_000));
  approvalText("<a ".repeat(60_000));
  approvalText("url(".repeat(60_000));
  assert.ok(performance.now() - t < 2000, "linear");
  const agent = readFileSync(join(ROOT, "lib", "agent.ts"), "utf8");
  assert.equal(agent.match(/previewOf\(/g)?.length, 2);
  assert.match(agent, /body: approvalText\(m\.html\)/);
});

test("send requests open from before are nobody's to rewrite (migration 12)", async () => {
  const pg = new PGlite();
  await migrate(pg as never, MIGRATIONS.slice(0, 11));
  for (const [id, kind, status] of [["open", "send_request", "pending"], ["back", "send_request", "returned"], ["sent", "send_request", "sent"], ["later", "send_request", "scheduled"], ["draft", "draft", "pending"]])
    await pg.query("insert into pending_sends (id, owner_email, account_email, payload, requested_by, kind, status, token_id) values ($1, 'a@example.com', 'a@example.com', '{}', 'x', $2, $3, 'codex')", [id, kind, status]);
  await migrate(pg as never);
  assert.deepEqual((await pg.query<{ id: string }>("select id from pending_sends where token_id is null order by id")).rows.map((r) => r.id), ["back", "later", "open"]);
});

test("Codex gets only the switches it knows, and no email when its shell can't be turned off (NV1)", async () => {
  const a = codexArgs("/tmp/x", "", new Set(["shell_tool", "unified_exec"]));
  assert.deepEqual(a.flatMap((x: string, i: number) => (x === "--disable" ? [a[i + 1]] : [])), ["shell_tool", "unified_exec"]);
  const said = codexFeatures("/fake/codex", {}, () => ({ status: 0, stdout: "shell_tool   stable  true\nplugins  stable true\n" }));
  assert.deepEqual([...said], ["shell_tool", "plugins"]);
  assert.equal(codexFeatures("/old/codex", {}, () => ({ status: 2, stdout: "" })), null);
  // A start that failed once isn't remembered, and an upgrade is noticed.
  assert.ok(codexFeatures("/old/codex", {}, () => ({ status: 0, stdout: "shell_tool x" })).has("shell_tool"));
  assert.ok(codexFeatures("/old/codex", {}, () => ({ status: 0, stdout: "shell_tool_2 x" }), Date.now() + 11 * 60_000).has("shell_tool_2"));
  let started = false;
  const r = await runCodex({ system: "", prompt: "mail", schema: {} }, { bin: "/x/codex", features: new Set(["plugins"]), spawnFn: () => ((started = true), {}) });
  assert.equal(r.ok, false);
  assert.equal(started, false);
});

test("an unexpected error's own text never reaches the client", () => {
  class DatabaseError extends Error {}
  assert.equal(ownWordsOnly(new Error("Add at least one recipient")), "Add at least one recipient");
  assert.equal(ownWordsOnly(Object.assign(new (class HttpError extends Error {})("Not yours"), { status: 403 })), "Not yours");
  for (const e of [new TypeError("(l.messages || []).slice is not a function"), new DatabaseError("invalid byte sequence"), Object.assign(new Error("relation x"), { code: "42P01" }), Object.assign(new Error("x"), { severity: "ERROR" }), new Error("failed", { cause: new Error("ECONNREFUSED 10.0.0.1") }), "text", null]) assert.equal(ownWordsOnly(e), UNEXPECTED);
});

// Auto triage and the voice profile run by themselves for every inbox (UI.20, UI.22). Both ask whether the
// owner may use the app and still has the inbox, before any mailbox is opened (C13, C18).
test("work that runs for every inbox checks the owner and the inbox before it opens a mailbox", () => {
  for (const [file, fn, opens] of [
    ["lib/autorun.ts", "export async function runDue", "runOne("],
    ["lib/voicebible.ts", "export async function keepVoiceBible", "mailboxFor("],
  ] as const) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const body = src.slice(src.indexOf(fn));
    const at = body.indexOf(opens);
    assert.ok(at > 0, file);
    for (const check of ["await mayRun(", "await stillOwns("]) assert.ok(body.indexOf(check) > 0 && body.indexOf(check) < at, `${file}: ${check}`);
    assert.doesNotMatch(src, /\bmailboxOf\b/);
  }
});
