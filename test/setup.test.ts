import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildState,
  canWriteEnv,
  cleanValues,
  codeMatches,
  envLines,
  handleSetup,
  mergeEnvFile,
  originOf,
  platformOf,
  setupCode,
  setupGate,
  setupLine,
  setupStatus,
  urlNotes,
  vercelLines,
  type SetupDeps,
  type SetupFacts } from "../lib/setup.ts";

const READY = {
  GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "x",
  SESSION_SECRET: "s".repeat(32),
  ALLOWED_EMAILS: "owner@example.com",
};

const FACTS: SetupFacts = {
  appName: "Angel Mail",
  appUrl: "http://localhost:3400",
  checks: [],
  engines: { rules: true },
  storage: "local",
  runner: { on: true, why: "default" },
  database: "embedded",
  demo: false,
};

function deps(env: Record<string, string | undefined>, signedIn: string | null = null, file = "") {
  const written: string[] = [];
  const d: SetupDeps = {
    env,
    signedIn: async () => signedIn,
    facts: () => FACTS,
    code: () => "abcd-efgh-jkmn",
    readEnvFile: async () => file,
    writeEnvFile: async (t) => void written.push(t),
  };
  return { d, written };
}

const get = (url = "http://localhost:3400/api/setup") => new Request(url);
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3400/api/setup", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("set up = a Google client, a session secret and someone allowed", () => {
  assert.deepEqual(setupStatus({}).missing, ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_SECRET", "ALLOWED_EMAILS"]);
  assert.equal(setupStatus(READY).configured, true);
  assert.deepEqual(setupStatus({ ...READY, SESSION_SECRET: "short" }).missing, ["SESSION_SECRET"]);
  assert.deepEqual(setupStatus({ ...READY, ALLOWED_EMAILS: "" }).missing, ["ALLOWED_EMAILS"]);
  // A Workspace domain counts as someone allowed; a public mail domain doesn't.
  // A server is one person's, so a domain alone lets nobody in; where each has an account, it counts.
  assert.equal(setupStatus({ ...READY, ALLOWED_EMAILS: "", ALLOWED_DOMAINS: "company.com" }).configured, false);
  assert.equal(setupStatus({ ...READY, ALLOWED_EMAILS: "", ALLOWED_DOMAINS: "company.com" }, false, true).configured, true);

  assert.equal(setupStatus({ ...READY, ALLOWED_EMAILS: "", ALLOWED_DOMAINS: "gmail.com" }).configured, false);
});

test("an edition that takes sign-ups (the cloud's invites) needs nobody in ALLOWED_EMAILS; self-host unchanged", () => {
  const cloud = { ...READY, ALLOWED_EMAILS: "" };
  assert.equal(setupStatus(cloud, true).configured, true);
  assert.deepEqual(setupStatus(cloud).missing, ["ALLOWED_EMAILS"]);
  assert.deepEqual(setupStatus(cloud, false).missing, ["ALLOWED_EMAILS"]);
  // The rest is still needed.
  assert.deepEqual(setupStatus({}, true).missing, ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_SECRET"]);
  // Set up, so a stranger is sent to sign-in instead of the self-host wizard.
  assert.equal(setupGate(setupStatus(cloud, true), null), "refused");
  assert.equal(setupLine(cloud, "http://localhost:3400", "abcd-efgh-jkmn", false, true), null);
  assert.match(setupLine(cloud, "http://localhost:3400", "abcd-efgh-jkmn", false)!, /setup\?code=abcd-efgh-jkmn/);
  const s = buildState({ ...cloud, SESSION_SECRET: "" }, { ...FACTS, signUps: true }, "http://localhost:3400", "open");
  assert.equal(s.access.signUps, true);
  assert.equal(s.steps.find((x) => x.id === "access")!.done, true);
  assert.equal(buildState(cloud, FACTS, "http://localhost:3400", "open").steps.find((x) => x.id === "access")!.done, false);
});

test("the gate: open until set up, then the signed-in owner only", () => {
  assert.equal(setupGate(setupStatus({}), null), "open");
  assert.equal(setupGate(setupStatus(READY), null), "refused");
  assert.equal(setupGate(setupStatus(READY), "owner@example.com"), "owner");
});

test("platforms, and only a dev server here may write .env.local", () => {
  assert.equal(platformOf({}), "local");
  assert.equal(platformOf({ NODE_ENV: "production" }), "server");
  assert.equal(platformOf({ NODE_ENV: "production", SM_DOCKER: "1" }), "docker");
  assert.equal(platformOf({ VERCEL: "1", SM_DOCKER: "1" }), "vercel");
  assert.equal(canWriteEnv({}), true);
  assert.equal(canWriteEnv({ NODE_ENV: "production" }), false);
  assert.equal(canWriteEnv({ SM_DOCKER: "1" }), false);
  assert.equal(canWriteEnv({ VERCEL: "1", VERCEL_ENV: "development" }), false);
});

test("the address: forwarded headers first; notes for a mismatch and plain http", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(originOf("http://0.0.0.0:3400/api/setup", h({ host: "localhost:3400" })), "http://localhost:3400");
  assert.equal(originOf("http://10.0.0.2:3400/x", h({ host: "10.0.0.2:3400", "x-forwarded-host": "mail.example.com", "x-forwarded-proto": "https" })), "https://mail.example.com");
  assert.deepEqual(urlNotes("http://localhost:3400", false, "http://localhost:3400", "local"), []);
  assert.match(urlNotes("http://localhost:3400", false, "https://mail.example.com", "docker")[0], /set APP_URL=https:\/\/mail\.example\.com/);
  assert.match(urlNotes("https://a.example.com", true, "https://b.example.com", "vercel")[0], /but APP_URL is https:\/\/a\.example\.com/);
  assert.match(urlNotes("http://mail.example.com", true, "http://mail.example.com", "server").join(" "), /plain http/);
  assert.deepEqual(urlNotes("http://localhost:3400", true, "http://localhost:3400", "docker"), []);
});

test("the state: steps done, booleans and counts only, never a value", () => {
  const env = { ...READY, ANTHROPIC_API_KEY: "sk-ant-secret", APP_URL: "https://mail.example.com" };
  const s = buildState(env, { ...FACTS, appUrl: "https://mail.example.com" }, "https://mail.example.com", "owner");
  assert.equal(s.configured, true);
  assert.equal(s.redirectUri, "https://mail.example.com/api/auth/callback");
  assert.deepEqual(s.steps.map((x) => [x.id, x.done]), [["google", true], ["secrets", true], ["access", true], ["ai", true], ["storage", true]]);
  assert.equal(s.ai.anthropicKey, true);
  const text = JSON.stringify(s);
  for (const v of ["sk-ant-secret", "s".repeat(32), "owner@example.com", "123-abc"]) assert.ok(!text.includes(v), `state leaks ${v}`);

  const fresh = buildState({}, { ...FACTS, checks: [{ level: "error", key: "S3", message: "half an S3 setup" }] }, "http://localhost:3411", "open");
  assert.deepEqual(fresh.steps.filter((x) => !x.done).map((x) => x.id), ["google", "secrets", "access", "storage"]);
  // APP_URL unset: the page tells Google where it was opened, and says to set APP_URL to it.
  assert.equal(fresh.redirectUri, "http://localhost:3411/api/auth/callback");
  assert.equal(fresh.urlNotes.length, 1);
  assert.equal(fresh.canWrite, true);
});

test("values: cleaned, checked, and only the non-secret keys", () => {
  const ok = cleanValues({ appUrl: "https://mail.example.com/inbox", clientId: " 123-abc.apps.googleusercontent.com ", emails: "A@x.com, b@y.org\nA@x.com", domains: "@co.com" });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.values, { APP_URL: "https://mail.example.com", GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", ALLOWED_EMAILS: "a@x.com,b@y.org", ALLOWED_DOMAINS: "co.com" });
  const bad = cleanValues({ appUrl: "ftp://x", clientId: "GOCSPX-secret", emails: "nope", domains: "gmail.com" });
  assert.deepEqual(bad.values, {});
  assert.equal(bad.problems.length, 4);
  assert.deepEqual(cleanValues({}).values, {});
});

test("lines to copy: values, generated secrets, a note for the client secret", () => {
  const text = envLines({ APP_URL: "http://localhost:3400", ALLOWED_EMAILS: "a@x.com" }, { SESSION_SECRET: "gen1", ENCRYPTION_KEY: "gen2" });
  assert.equal(text, "APP_URL=http://localhost:3400\nALLOWED_EMAILS=a@x.com\nGOOGLE_CLIENT_SECRET=   # paste the client secret Google showed you\nSESSION_SECRET=gen1\nENCRYPTION_KEY=gen2");
  const v = vercelLines({ GOOGLE_CLIENT_ID: "1-a.apps.googleusercontent.com" });
  assert.match(v, /^printf '%s' '1-a\.apps\.googleusercontent\.com' \| vercel env add GOOGLE_CLIENT_ID production$/m);
  // Secrets are asked for by the CLI, never put on the command line.
  assert.match(v, /^vercel env add SESSION_SECRET production$/m);
  assert.match(v, /vercel deploy --prod$/);
});

test(".env.local: replaced in place, appended, comments kept, only writable keys", () => {
  const before = "# mine\nSESSION_SECRET=keepme\nexport APP_URL=http://old\nAPP_URL=http://dupe\n";
  const after = mergeEnvFile(before, { APP_URL: "http://localhost:3400", ALLOWED_EMAILS: "a@x.com" });
  const lines = after.trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, 3), ["# mine", "SESSION_SECRET=keepme", "APP_URL=http://localhost:3400"]);
  assert.equal(lines.filter((l) => l.startsWith("APP_URL")).length, 1);
  assert.match(lines.at(-2)!, /^# Written by \/setup/);
  assert.equal(lines.at(-1), "ALLOWED_EMAILS=a@x.com");
  assert.equal(mergeEnvFile("", { APP_URL: "http://x" }).split("\n")[1], "APP_URL=http://x");
  assert.throws(() => mergeEnvFile("", { SESSION_SECRET: "x" } as never), /can't be written/);
  assert.throws(() => mergeEnvFile("", { APP_URL: "http://x\nSESSION_SECRET=y" }), /character/);
});

test("the setup code: one per process, compared exactly", () => {
  const c = setupCode();
  assert.match(c, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.equal(setupCode(), c);
  assert.equal(codeMatches(` ${c.toUpperCase()} `, c), true);
  assert.equal(codeMatches(c.slice(0, -1) + (c.endsWith("a") ? "b" : "a"), c), false);
  assert.equal(codeMatches(undefined, c), false);
  assert.equal(codeMatches("", ""), false);
});

test("the start-up line: with the code on a dev server, without it elsewhere, none once set up", () => {
  assert.match(setupLine({}, "http://localhost:3400", "abcd-efgh-jkmn", true)!, /^To connect Gmail, open http:\/\/localhost:3400\/setup\?code=abcd-efgh-jkmn/);
  const docker = setupLine({ SM_DOCKER: "1", NODE_ENV: "production" }, "http://localhost:3400", "abcd-efgh-jkmn", false)!;
  assert.match(docker, /open http:\/\/localhost:3400\/setup to finish/);
  assert.ok(!docker.includes("abcd"));
  assert.equal(setupLine(READY, "http://localhost:3400", "abcd-efgh-jkmn", false), null);
});

test("route: answers anyone while not set up", async () => {
  const r = await handleSetup(get(), deps({}).d);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.gate, "open");
  assert.equal(j.configured, false);
});

test("route: refuses once set up, GET and POST, unless the owner is signed in", async () => {
  for (const req of [get(), post({ code: "abcd-efgh-jkmn", values: { emails: "evil@x.com" } })]) {
    const { d, written } = deps(READY);
    const r = await handleSetup(req, d);
    assert.equal(r.status, 404);
    assert.deepEqual(written, []);
  }
  const owner = await handleSetup(get(), deps(READY, "owner@example.com").d);
  assert.equal(owner.status, 200);
  assert.equal((await owner.json()).gate, "owner");
  // The cloud with no ALLOWED_EMAILS is set up too: strangers get the 404, not the wizard.
  const cloud = deps({ ...READY, ALLOWED_EMAILS: "" });
  assert.equal((await handleSetup(get(), { ...cloud.d, facts: () => ({ ...FACTS, signUps: true }) })).status, 404);
  assert.equal((await handleSetup(get(), cloud.d)).status, 200);
});

test("route: writes .env.local only on a dev server, with the code, from the same origin", async () => {
  const body = { code: "abcd-efgh-jkmn", values: { emails: "me@x.com", clientId: "123-abc.apps.googleusercontent.com" } };

  for (const env of [{ NODE_ENV: "production" }, { SM_DOCKER: "1" }, { VERCEL: "1" }]) {
    const { d, written } = deps(env);
    assert.equal((await handleSetup(post(body), d)).status, 403);
    assert.deepEqual(written, []);
  }

  let x = deps({});
  assert.equal((await handleSetup(post({ ...body, code: "wrong-code-here" }), x.d)).status, 403);
  assert.equal((await handleSetup(post(body, { origin: "https://evil.example" }), x.d)).status, 403);
  assert.equal((await handleSetup(post({ ...body, values: { clientId: "GOCSPX-secret" } }), x.d)).status, 400);
  assert.equal((await handleSetup(post({ ...body, values: {} }), x.d)).status, 400);
  assert.deepEqual(x.written, []);

  x = deps({}, null, "SESSION_SECRET=mine\n");
  const ok = await handleSetup(post(body, { origin: "http://localhost:3400" }), x.d);
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).written, ["GOOGLE_CLIENT_ID", "ALLOWED_EMAILS"]);
  assert.match(x.written[0], /^SESSION_SECRET=mine\n/);
  assert.match(x.written[0], /GOOGLE_CLIENT_ID=123-abc\.apps\.googleusercontent\.com\nALLOWED_EMAILS=me@x\.com\n$/);
});
