import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BIG_FILE, CliError, EXIT, OLD_TOKEN_FILE, OLD_URL_FILE, TOKEN_FILE, URL_FILE, attachment, callTool, cleanUrl, envVar, errorCode, format, formatWorkflows, parseCommand, readToken, readUrl, renameNotice, rpc, workflowSteps } from "./sterling.mjs";

const io = (files = {}, stdin = "") => {
  const warnings = [];
  return {
    warnings,
    read: (p) => {
      if (!(p in files)) throw new Error("ENOENT");
      return typeof files[p] === "string" ? Buffer.from(files[p]) : files[p];
    },
    stdin: () => stdin,
    warn: (m) => warnings.push(m),
  };
};
const fails = (argv, re, x = io()) =>
  assert.throws(() => parseCommand(argv, x), (e) => e instanceof CliError && e.code === EXIT.input && re.test(e.message));

test("draft: recipients, body file, html, reply, account", () => {
  const x = io({ "note.md": "Hi Jordan,\n\nShort one." });
  const c = parseCommand(["draft", "--to", "Jordan <j@x.com>, sam@x.com", "--to", "pat@x.com", "--cc", "c@x.com", "--subject", "Pilot", "--body-file", "note.md", "--account", "alex@morganreed.example"], x);
  assert.deepEqual(c, {
    kind: "call",
    tool: "create_draft",
    json: false,
    args: { to: ["Jordan <j@x.com>", "sam@x.com", "pat@x.com"], cc: ["c@x.com"], subject: "Pilot", body: "Hi Jordan,\n\nShort one.", account: "alex@morganreed.example" },
  });
  const r = parseCommand(["request-send", "--reply-to", "t123", "--reply-all", "--body", "<p>Yes</p>", "--html", "--no-track", "--json"], x);
  assert.equal(r.tool, "request_send");
  assert.equal(r.json, true);
  assert.deepEqual(r.args, { body: "<p>Yes</p>", body_is_html: true, reply_to_thread_id: "t123", reply_all: true, track: false });
  assert.deepEqual(parseCommand(["request-send", "--draft-id", "r-9"], x).args, { draft_id: "r-9" });
  assert.equal(parseCommand(["draft", "--to", "a@b.co", "--body-file", "-"], io({}, "from stdin")).args.body, "from stdin");
});

test("bad input is refused with exit code 2", () => {
  fails(["draft", "--subject", "x"], /--to/);
  fails(["draft", "--to", "a@b.co", "--body", "x", "--body-file", "f"], /not both/);
  fails(["draft", "--to", "a@b.co", "--body-file", "missing.md"], /Can't read missing\.md/);
  fails(["draft", "--to", "a@b.co", "--draft-id", "x"], /request-send/);
  fails(["draft", "--to", "a@b.co", "--bogus"], /bogus/);
  fails(["wait"], /review ids/);
  fails(["wait", "abc", "--timeout", "90"], /0 to 50/);
  fails(["review"], /one review id/);
  fails(["remind", "t1"], /time/);
  fails(["call", "x", "{nope"], /JSON/);
  fails(["propose", "--file", "p.json"], /readable JSON/);
  fails(["nonsense"], /Unknown command/);
});

test("the other commands map to their tools", () => {
  const x = io({ "p.json": '{"title":"Newsletters","items":[]}' });
  const t = (argv) => parseCommand(argv, x);
  assert.deepEqual(t(["accounts"]).tool, "list_accounts");
  assert.deepEqual(t(["search", "from:jordan", "newer_than:7d", "--limit", "5"]).args, { query: "from:jordan newer_than:7d", limit: 5 });
  assert.deepEqual(t(["thread", "t9", "--account", "a@b.co"]).args, { thread_id: "t9", account: "a@b.co" });
  assert.deepEqual(t(["drafts", "--status", "returned"]).args, { status: "returned" });
  assert.deepEqual(t(["review", "r1"]).args, { review_id: "r1" });
  assert.deepEqual(t(["revise", "r1", "--body", "Shorter."]).args, { review_id: "r1", body: "Shorter." });
  assert.deepEqual(t(["wait", "r1", "r2", "--timeout", "30"]).args, { review_ids: ["r1", "r2"], timeout_seconds: 30 });
  assert.deepEqual(t(["wait", "r1"]).args.timeout_seconds, 50);
  assert.deepEqual(t(["propose", "--file", "p.json"]), { kind: "call", tool: "propose_actions", args: { title: "Newsletters", items: [] }, json: false });
  assert.deepEqual(t(["remind", "t1", "tomorrow", "9am", "--condition", "regardless"]).args, { thread_id: "t1", when: "tomorrow 9am", condition: "regardless" });
  assert.deepEqual(t(["call", "get_send_status", '{"request_id":"x"}']).args, { request_id: "x" });
  assert.equal(t([]).kind, "help");
  assert.equal(t(["login"]).kind, "login");
});

test("files: a local path becomes base64 with its type, a URL passes through, big files warn", () => {
  const x = io({ "/tmp/Proposal Q4.pdf": Buffer.from("%PDF-1.4 hello"), "big.bin": Buffer.alloc(BIG_FILE + 1) });
  assert.deepEqual(attachment("/tmp/Proposal Q4.pdf", x.read, x.warn), { filename: "Proposal Q4.pdf", content_type: "application/pdf", content_base64: Buffer.from("%PDF-1.4 hello").toString("base64") });
  assert.deepEqual(attachment("https://files.example.com/a/Deck%20v2.pptx?sig=1", x.read, x.warn), { filename: "Deck v2.pptx", url: "https://files.example.com/a/Deck%20v2.pptx?sig=1" });
  assert.equal(x.warnings.length, 0);
  assert.equal(attachment("big.bin", x.read, x.warn).content_type, "application/octet-stream");
  assert.match(x.warnings[0], /public https URL/);
  assert.throws(() => attachment("nope.txt", x.read, x.warn), /Can't read nope\.txt/);
  const c = parseCommand(["draft", "--to", "a@b.co", "--attach", "/tmp/Proposal Q4.pdf", "--attach", "https://x.co/f.png"], x);
  assert.equal(c.args.attachments.length, 2);
});

test("the server: ANGEL_MAIL_URL, then the saved address, then cli/url.txt; no default (M3.1)", () => {
  const files = { saved: "https://mail.example.com/\n", local: "https://other.example\n" };
  const read = (f) => {
    if (!(f in files)) throw new Error("ENOENT");
    return files[f];
  };
  assert.equal(readUrl({ ANGEL_MAIL_URL: " http://localhost:3430/ " }, read, ["saved", "local"]), "http://localhost:3430");
  assert.equal(readUrl({ STERLING_MAIL_URL: " http://localhost:3431/ " }, read, ["saved", "local"]), "http://localhost:3431", "the name before N.1c");
  assert.equal(readUrl({ ANGEL_MAIL_URL: "http://localhost:1", STERLING_MAIL_URL: "http://localhost:2" }, read, []), "http://localhost:1");
  assert.equal(readUrl({}, read, ["saved", "local"]), "https://mail.example.com");
  assert.equal(readUrl({}, read, ["missing", "local"]), "https://other.example");
  assert.equal(readUrl({}, read, ["missing"]), "", "nothing set: the CLI asks for it instead of guessing");
  assert.equal(cleanUrl("http://mail.example.com"), "", "plain http only on this computer");
  assert.equal(cleanUrl("mail.example.com"), "");
  assert.equal(cleanUrl("https://mail.example.com\nsecond line"), "https://mail.example.com");
});

test("token from the environment first, then the file; errors map to exit codes", () => {
  const none = () => "";
  assert.equal(readToken({ ANGEL_MAIL_TOKEN: " smt_env " }, () => "smt_file", () => "smt_key"), "smt_env");
  assert.equal(readToken({ STERLING_MAIL_TOKEN: " smt_old " }, () => "smt_file", () => "smt_key"), "smt_old", "the name before N.1c");
  assert.equal(readToken({ ANGEL_MAIL_TOKEN: " ", STERLING_MAIL_TOKEN: "smt_old" }, () => "", () => ""), "smt_old");
  assert.equal(readToken({}, () => "smt_file", () => "smt_key"), "smt_key");
  assert.equal(readToken({}, () => "smt_file\n", none), "smt_file");
  assert.equal(readToken({}, () => { throw new Error("ENOENT"); }, none), "");
  assert.equal(errorCode("No such item among yours"), EXIT.notFound);
  assert.equal(errorCode("Unknown tool: propose_actions"), EXIT.notFound);
  assert.equal(errorCode("x@y.com is not one of your linked inboxes"), EXIT.auth);
  assert.equal(errorCode("Gmail: Backend Error"), EXIT.server);
  assert.equal(errorCode("Add at least one recipient"), EXIT.input);
});

test("a tool error comes back as a CliError with its exit code; results are readable", async () => {
  const fetchFn = async (_u, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.headers.authorization, "Bearer smt_t");
    if (body.params.name === "get_draft_review") return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "Error: No such item among yours" }], isError: true } }));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { status: "waiting", review_id: "r1", review_url: "https://m/?review=r1" } } }));
  };
  const opts = { url: "https://m", token: "smt_t", fetchFn };
  await assert.rejects(callTool("get_draft_review", { review_id: "zz" }, opts), (e) => e instanceof CliError && e.code === EXIT.notFound);
  const out = await callTool("create_draft", {}, opts);
  assert.equal(format("create_draft", out), "Waiting in Agent drafts: https://m/?review=r1\nreview id: r1");
  await assert.rejects(callTool("x", {}, { ...opts, fetchFn: async () => new Response("", { status: 401 }) }), (e) => e.code === EXIT.auth);
});

test("output names the owner the server names, and reads owner_* or the old allen_* fields (F.2)", () => {
  assert.equal(format("request_send", { owner_name: "Alex", review_url: "https://m/?review=r1", review_id: "r1" }), "Waiting for Alex to send: https://m/?review=r1\nreview id: r1");
  assert.equal(format("request_send", { review_url: "u", review_id: "r1" }), "Waiting for the owner to send: u\nreview id: r1");
  const item = { review_id: "r1", status: "sent", version: 1, to: ["a@x.com"], subject: "Hi" };
  const newer = format("get_draft_review", { ...item, owner_name: "Alex", owner_changed: "you changed 1 paragraph", owner_note: "shorter", diff: { summary: "you changed 1 paragraph", paragraphs: [] } });
  assert.match(newer, /\(you changed 1 paragraph\)/);
  assert.match(newer, /Alex's note: shorter/);
  assert.match(newer, /Alex changed 1 paragraph:/);
  const older = format("get_draft_review", { ...item, allen_changed: "you changed the subject", allen_note: "shorter" });
  assert.match(older, /\(you changed the subject\)/);
  assert.match(older, /The owner's note: shorter/);
  assert.equal(format("wait_for_review", { decided: true, owner_name: "Alex", items: [] }), "Alex acted:");
});

test("N.1c: new names first, the ones from before still read; old command names say the new one on stderr", () => {
  assert.equal(envVar({ ANGEL_MAIL_URL: "a", STERLING_MAIL_URL: "b" }, "ANGEL_MAIL_URL", "STERLING_MAIL_URL"), "a");
  assert.equal(envVar({ STERLING_MAIL_URL: " b " }, "ANGEL_MAIL_URL", "STERLING_MAIL_URL"), "b");
  assert.equal(envVar({}, "ANGEL_MAIL_URL", "STERLING_MAIL_URL"), "");
  // Files: ~/.config/angel-mail first, then ~/.config/sterling-mail (never written any more).
  assert.match(TOKEN_FILE, /\.config\/angel-mail\/token$/);
  assert.match(OLD_TOKEN_FILE, /\.config\/sterling-mail\/token$/);
  assert.match(URL_FILE, /\.config\/angel-mail\/url$/);
  const only = (path, value) => (f) => {
    if (f !== path) throw new Error("ENOENT");
    return value;
  };
  assert.equal(readToken({}, only(OLD_TOKEN_FILE, "smt_old\n"), () => ""), "smt_old");
  assert.equal(readToken({}, (f) => (f === TOKEN_FILE ? "smt_new" : "smt_old"), () => ""), "smt_new");
  assert.equal(readUrl({}, only(OLD_URL_FILE, "https://old.example\n")), "https://old.example");
  // `sterling` and `sterling-mail` (older links and bins) still run, with one line on stderr.
  assert.match(renameNotice("/Users/x/.local/bin/sterling"), /^sterling: this command is now called angel/);
  assert.match(renameNotice("/usr/local/bin/sterling-mail"), /now called angel/);
  for (const ran of ["/Users/x/.local/bin/angel", "/repo/cli/sterling.mjs", ""]) assert.equal(renameNotice(ran), "", ran);
});

test("cli/package.json: the published command is angel", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  assert.equal(pkg.name, "angel-mail-cli");
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.license, "AGPL-3.0-only");
  assert.deepEqual(pkg.bin, { angel: "./angel.mjs" });
  assert.deepEqual([...pkg.files].sort(), ["README.md", "angel.mjs", "claude-code.mjs", "sterling.mjs", "worker.mjs"]);
  assert.equal(pkg.repository.directory, "cli");
  assert.equal(pkg.publishConfig.access, "public");
});

test("workflows: list them, and print one with its arguments (MCP prompts)", async () => {
  assert.deepEqual(parseCommand(["workflows"]), { kind: "workflows", json: false });
  assert.deepEqual(parseCommand(["workflow", "write_email", "--arg", "to=jordan@x.com", "--arg", "about=Friday = better", "--account", "a@b.com", "--json"]), {
    kind: "workflow",
    name: "write_email",
    args: { to: "jordan@x.com", about: "Friday = better", account: "a@b.com" },
    json: true,
  });
  fails(["workflow"], /Give one workflow name/);
  fails(["workflow", "sort_inbox", "--arg", "nokey"], /--arg takes key=value/);
  fails(["workflow", "sort_inbox", "--arg", "=x"], /--arg takes key=value/);

  const text = formatWorkflows([
    { name: "sort_inbox", title: "Sort my inbox", description: "Sort the new mail.", arguments: [{ name: "account", required: false }] },
    { name: "write_email", title: "Write an email", description: "Write one.", arguments: [{ name: "to", required: true }] },
    { name: "revise_returned", title: "Revise", description: "Revise.", arguments: [] },
  ]);
  assert.match(text, /^sort_inbox {15}Sort my inbox\n {25}Sort the new mail\.\n {25}angel workflow sort_inbox \[--arg account=…\]/);
  assert.match(text, /angel workflow write_email --arg to=…/);
  assert.doesNotMatch(text.split("revise_returned")[1], /angel workflow/);
  assert.equal(formatWorkflows([]), "This server has no workflows.");
  assert.equal(workflowSteps({ messages: [{ role: "user", content: { type: "text", text: "1. Do this" } }] }), "1. Do this");

  // prompts/get goes out as JSON-RPC; an unknown workflow is "not found" (-32602 → exit 4).
  let sent;
  const fetchFn = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: sent.id, error: { code: -32602, message: "Unknown prompt: nope" } }), { status: 200 });
  };
  await assert.rejects(rpc("prompts/get", { name: "nope", arguments: {} }, { url: "https://mail.example.com", token: "smt_x", fetchFn }), (e) => e instanceof CliError && e.code === EXIT.notFound);
  assert.equal(sent.method, "prompts/get");
  assert.deepEqual(sent.params, { name: "nope", arguments: {} });
});
