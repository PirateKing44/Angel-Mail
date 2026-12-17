import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkerAuthError, backoff, makeWorker } from "./worker.mjs";
import { CliError, EXIT, parseCommand, readWorkerToken } from "./sterling.mjs";

// A fake server: answers by path, records every request.
function server(routes) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, method: init.method || "GET", auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const h = routes[u.pathname] ?? routes["*"];
    const [status, body] = typeof h === "function" ? h(u, init) : h;
    if (status === "throw") throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
    return { ok: status < 300, status, json: async () => body };
  };
  return { calls, fetchFn };
}
const quiet = { log: () => {}, status: () => ({ claude: { installed: true, signedIn: true, plan: "max" } }), sleep: async () => {}, host: "mini" };
const JOB = { id: "j1", skill: "draft", tries: 1, input: { system: "S", prompt: "the email", schema: { type: "object" }, model: "claude-sonnet-5-5", timeoutMs: 120000 } };

test("checks in, claims a job, runs Claude Code with exactly the job's material, posts the answer", async () => {
  const s = server({
    "/api/jobs/heartbeat": [200, { ok: true, enabled: true, label: "Mac mini" }],
    "/api/jobs/next": [200, { job: JOB, enabled: true }],
    "/api/jobs/j1/result": [200, { status: "done" }],
  });
  let asked;
  const claude = async (req, opts) => ((asked = { req, opts }), { ok: true, json: { body: "Hi", unsure: [] } });
  const r = await makeWorker({ url: "https://mail.example.com/", token: "smw_x", fetchFn: s.fetchFn, runners: { claude }, ...quiet }).run({ once: true });
  assert.deepEqual(r, { ran: true, ok: true });
  assert.deepEqual(asked.req, { system: "S", prompt: "the email", schema: { type: "object" }, model: "claude-sonnet-5-5" });
  assert.equal(asked.opts.timeoutMs, 120000);
  assert.deepEqual(s.calls.map((c) => c.path), ["/api/jobs/heartbeat", "/api/jobs/next?wait=50&skills=draft,profile,triage", "/api/jobs/j1/result"]);
  assert.ok(s.calls.every((c) => c.auth === "Bearer smw_x"));
  assert.equal(s.calls[0].body.host, "mini");
  assert.equal(s.calls[0].body.claude.signedIn, true);
  assert.deepEqual(s.calls[2].body, { ok: true, json: { body: "Hi", unsure: [] }, engine: "claude" });
});

test("a run that timed out goes back for one more try; a sign-in failure doesn't", async () => {
  for (const [r, retry] of [
    [{ ok: false, error: "Claude Code took over 2 minutes; try again.", timedOut: true }, true],
    [{ ok: false, error: "Claude Code isn't signed in on this Mac." }, false],
  ]) {
    const s = server({ "/api/jobs/heartbeat": [200, { enabled: true, label: "Mac mini" }], "/api/jobs/next": [200, { job: JOB }], "/api/jobs/j1/result": [200, { status: retry ? "waiting" : "failed" }] });
    const out = await makeWorker({ url: "https://m", token: "smw_x", fetchFn: s.fetchFn, runners: { claude: async () => r }, ...quiet }).run({ once: true });
    assert.equal(out.ok, false);
    const post = s.calls.find((c) => c.path === "/api/jobs/j1/result");
    assert.deepEqual(post.body, { ok: false, error: r.error, retry });
    // The failure is reported in a heartbeat right after, for Settings.
    assert.equal(s.calls.at(-1).path, "/api/jobs/heartbeat");
    assert.equal(s.calls.at(-1).body.lastError, r.error);
  }
});

test("codex as the engine", async () => {
  const s = server({ "/api/jobs/heartbeat": [200, { enabled: true, label: "Mac mini" }], "/api/jobs/next": [200, { job: JOB }], "/api/jobs/j1/result": [200, { status: "done" }] });
  let used = "";
  const runners = { claude: async () => ((used = "claude"), { ok: true, json: {} }), codex: async () => ((used = "codex"), { ok: true, json: { body: "x" } }) };
  await makeWorker({ url: "https://m", token: "smw_x", engine: "codex", fetchFn: s.fetchFn, runners, ...quiet }).run({ once: true });
  assert.equal(used, "codex");
  assert.equal(s.calls.at(-1).body.engine, "codex");
});

test("switched off: no job is asked for until it's on again", async () => {
  const s = server({ "/api/jobs/heartbeat": [200, { enabled: false, label: "Mac mini" }], "/api/jobs/next": [200, { job: null, enabled: false }] });
  assert.deepEqual(await makeWorker({ url: "https://m", token: "smw_x", fetchFn: s.fetchFn, ...quiet }).run({ once: true }), { ran: false, off: true });
});

test("a refused token stops the worker with an auth error; network trouble backs off", async () => {
  const s = server({ "*": [401, { error: "refused" }] });
  await assert.rejects(makeWorker({ url: "https://m", token: "smw_x", fetchFn: s.fetchFn, ...quiet }).run({ once: true }), WorkerAuthError);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(backoff), [5000, 10000, 20000, 40000, 60000, 60000]);
  // Not reachable, then back: keeps going without giving up.
  let n = 0;
  const waits = [];
  const ctl = new AbortController();
  const flaky = server({
    "/api/jobs/heartbeat": () => (n++ < 2 ? ["throw"] : [200, { enabled: true, label: "Mac mini" }]),
    "/api/jobs/next": () => (ctl.abort(), [200, { job: null }]),
  });
  await makeWorker({ url: "https://m", token: "smw_x", fetchFn: flaky.fetchFn, ...quiet, sleep: async (ms) => void waits.push(ms) }).run({ signal: ctl.signal });
  assert.deepEqual(waits, [5000, 10000]);
});

test("angel worker: flags, and the token from env, Keychain, then file", () => {
  assert.deepEqual(parseCommand(["worker"]), { kind: "worker", engine: "claude", skills: ["draft", "profile", "triage"], once: false });
  assert.deepEqual(parseCommand(["worker", "--engine", "codex", "--skills", "draft", "--once"]), { kind: "worker", engine: "codex", skills: ["draft"], once: true });
  assert.deepEqual(parseCommand(["worker", "login"]), { kind: "worker-login" });
  for (const bad of [["worker", "--engine", "gpt"], ["worker", "--skills", "send"], ["worker", "start"]]) assert.throws(() => parseCommand(bad), (e) => e instanceof CliError && e.code === EXIT.input);
  const none = () => {
    throw new Error("ENOENT");
  };
  assert.equal(readWorkerToken({ ANGEL_WORKER_TOKEN: " smw_env " }, none, () => "smw_kc"), "smw_env");
  // The name from before N.1c still works; the new one wins when both are set.
  assert.equal(readWorkerToken({ STERLING_WORKER_TOKEN: " smw_old " }, none, () => "smw_kc"), "smw_old");
  assert.equal(readWorkerToken({ ANGEL_WORKER_TOKEN: "smw_new", STERLING_WORKER_TOKEN: "smw_old" }, none, () => ""), "smw_new");
  assert.equal(readWorkerToken({}, none, () => "smw_kc"), "smw_kc");
  assert.equal(readWorkerToken({}, () => "smw_file\n", () => ""), "smw_file");
  assert.equal(readWorkerToken({}, none, () => ""), "");
});
