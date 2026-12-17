import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { OPERATOR_FRESH_MS, OPERATOR_SIGN_IN, chooseEdition, editionRoute, isOperatorPath, operatorRefusal, safeNext, selfHostEdition, signInIsFresh, signInNext, type Edition, type EditionModule } from "../lib/edition.ts";
import { SIGN_UP_PAGE, signUpHref } from "../lib/signuplink.ts";
import { resolveConfig } from "../lib/config.ts";
import { ONE_OWNER } from "../lib/signin.ts";
import { MIGRATIONS, allSignature, checksum, listSignature, migrate, setProblem, type MigrationSet } from "../lib/migrations.ts";
import { LINK_SQL, LINK_WITHIN_SQL, MAILBOX_COUNT_SQL, UNLINKED_TOKENS_SQL, mailboxLimitMessage } from "../lib/mailboxes.ts";
import { HOME_TABLE, homePolicy, type Attempt } from "../lib/router.ts";
import { DEFAULT_ENGINES } from "../lib/config.ts";

const ROOT = join(import.meta.dirname, "..");
const HOUSE = { keys: "house" } as Attempt;

test("self-host: the allowlist decides, nothing is limited or metered, and there are no extra routes", async () => {
  // One person's server: the first address, whatever else is listed.
  const one = selfHostEdition({ ALLOWED_EMAILS: "me@example.com, second@example.com", ALLOWED_DOMAINS: "team.example" });
  assert.equal(await one.signIn.session("me@example.com"), true);
  for (const other of ["second@example.com", "someone@team.example"]) {
    assert.equal(await one.signIn.session(other), false);
    assert.deepEqual(await one.signIn.admit({ email: other, verified: true, invite: "" }), { ok: false, status: 403, message: ONE_OWNER });
  }
  // Several people only where each has an account of their own (tenancy multi).
  const e = selfHostEdition({ ALLOWED_EMAILS: "me@example.com", ALLOWED_DOMAINS: "team.example" }, "multi");
  assert.equal(e.id, "self-host");
  assert.equal(await e.signIn.session("me@example.com"), true);
  assert.equal(await e.signIn.session("someone@team.example"), true);
  assert.equal(await e.signIn.session("stranger@example.org"), false);
  assert.deepEqual(await e.signIn.admit({ email: "me@example.com", verified: false, invite: "" }), { ok: true, isNew: false });
  // A domain match needs Google's word that the address is theirs, as before.
  assert.equal((await e.signIn.admit({ email: "x@team.example", verified: false, invite: "" })).ok, false);
  const no = await e.signIn.admit({ email: "stranger@example.org", verified: true, invite: "ABCD-EFGH" });
  assert.deepEqual(no, { ok: false, status: 403, message: "stranger@example.org is not allowed to use this mailbox." });
  assert.equal(e.signIn.signUp(), null);
  assert.equal(await e.mailboxLimit("me@example.com", "default"), null);
  assert.equal(await e.allowance.claim("me@example.com", "premium", HOUSE), true);
  assert.deepEqual(await e.allowance.allowance("me@example.com"), {});
  assert.deepEqual(await e.settings("me@example.com"), []);
  assert.equal(await e.onboarding("me@example.com"), null);
  // Nobody runs a service here: no operator, nothing to show one.
  assert.equal(e.isOperator("me@example.com"), false);
  assert.deepEqual(await e.operator("me@example.com"), []);
  assert.equal(e.migrations, null);
  assert.deepEqual(e.dataTables, []);
  assert.equal(editionRoute(e, ["billing", "webhook"]), null);
});

test("signUpHref: carries the app, an invite and a referral, and nothing else", () => {
  assert.equal(signUpHref(SIGN_UP_PAGE, { app: false, invite: "", ref: "" }), "/signup");
  assert.equal(signUpHref(SIGN_UP_PAGE, { app: true, invite: " ABCD-EFGH ", ref: "WXYZ2345" }), "/signup?app=1&invite=ABCD-EFGH&ref=WXYZ2345");
  // From the address bar (app/signup): strings, arrays or junk.
  assert.equal(signUpHref("/api/auth/google", { app: "1", invite: ["A", "B"], ref: "a&next=/operator" }), "/api/auth/google?app=1");
  assert.equal(signUpHref("/", { app: "yes" }), "/");
});

const fakeModule = (made: string[]): EditionModule => ({
  id: "cloud",
  create: () => {
    made.push("cloud");
    return { ...selfHostEdition({}), id: "cloud", routes: { "a/b": { GET: async () => new Response("ok") } }, checks: () => [{ level: "info", key: "edition", message: "cloud on" }] } satisfies Edition;
  },
});

test("chooseEdition: the configured edition when its package is here, else self-host with a reason", () => {
  const made: string[] = [];
  // A maintainer's copy: the cloud package is in the folder, the config says self-host; the cloud is never made.
  const home = chooseEdition("self-host", fakeModule(made), {});
  assert.equal(home.edition.id, "self-host");
  assert.deepEqual(home.checks, []);
  assert.deepEqual(made, []);
  // The public repo configured as cloud: no package, so self-host and an error in the checklist.
  const missing = chooseEdition("cloud", null, {});
  assert.equal(missing.edition.id, "self-host");
  assert.equal(missing.checks[0].level, "error");
  assert.match(missing.checks[0].message, /doesn't have that edition's package/);
  const cloud = chooseEdition("cloud", fakeModule(made), {});
  assert.equal(cloud.edition.id, "cloud");
  assert.deepEqual(made, ["cloud"]);
  assert.deepEqual(cloud.checks.map((c) => c.message), ["cloud on"]);
  assert.ok(editionRoute(cloud.edition, ["a", "b"])?.GET);
  assert.equal(editionRoute(cloud.edition, ["a"]), null);
  assert.equal(editionRoute(cloud.edition, ["__proto__"]), null);
});

test("the operator's lock: everyone else gets a 404; a change needs a Google sign-in from the last hour", () => {
  const now = 1_800_000_000_000;
  const ask = (operator: boolean, changes: boolean, signedInAt: number | null) => operatorRefusal({ operator, changes, signedInAt, now });
  // Signed out, a customer, an agent's token: the same as a path that doesn't exist, fresh or not.
  for (const at of [null, now, now - 1]) for (const changes of [false, true]) assert.deepEqual(ask(false, changes, at), { status: 404, error: "Not found" });
  // The operator may look with any session, and change things only with a fresh one.
  assert.equal(ask(true, false, now - 20 * 86_400_000), null);
  assert.equal(ask(true, true, now - OPERATOR_FRESH_MS), null);
  for (const at of [null, now - OPERATOR_FRESH_MS - 1, now + 10 * 60_000]) {
    const no = ask(true, true, at);
    assert.equal(no?.status, 403);
    assert.equal(no?.signIn, OPERATOR_SIGN_IN);
  }
  assert.equal(signInIsFresh(null, now), false);
  // Everything under admin/ is the operator's, marked or not, existing or not.
  assert.equal(isOperatorPath({}, ["admin", "comp"]), true);
  assert.equal(isOperatorPath(null, ["admin", "made-up"]), true);
  assert.equal(isOperatorPath({ operator: true }, ["x"]), true);
  assert.equal(isOperatorPath({}, ["billing", "checkout"]), false);
  // After signing in: an app's consent or the operator's page, nothing else.
  assert.equal(signInNext("/operator"), "/operator");
  assert.equal(signInNext("/oauth/authorize?x=1"), "/oauth/authorize?x=1");
  for (const bad of ["", "/", "/operator/x", "//evil.example", "https://evil.example/operator"]) assert.equal(signInNext(bad), null);
});

test("the operator's lock is in front of the routes: the catch-all asks it before any route runs", () => {
  const src = readFileSync(join(ROOT, "app/api/edition/[...path]/route.ts"), "utf8");
  const lock = src.indexOf("operatorRefusal({");
  assert.ok(lock > 0 && src.indexOf("isOperatorPath(route, path)") < lock && lock < src.indexOf("await fn(req"), "operatorRefusal must come before the first call of a route");
  for (const f of ["app/api/edition/operator/route.ts", "app/operator/page.tsx"]) assert.match(readFileSync(join(ROOT, f), "utf8"), /isOperator\(owner\)/);
  // No other route of the app hands out the operator's sections.
  for (const f of files(join(ROOT, "app"))) if (!f.endsWith("edition/operator/route.ts")) assert.doesNotMatch(readFileSync(f, "utf8"), /\.operator\(/, f);
});

test("safeNext keeps a sign-in on this server", () => {
  assert.equal(safeNext("/welcome"), "/welcome");
  assert.equal(safeNext(undefined), "/");
  assert.equal(safeNext("https://evil.example/"), "/");
  assert.equal(safeNext("//evil.example/x"), "/");
  assert.equal(safeNext("/\\evil.example"), "/");
});

test("config: edition from the file or SM_EDITION; the cloud section passes through without secrets", () => {
  assert.equal(resolveConfig(undefined, {}).config.edition, "self-host");
  assert.deepEqual(resolveConfig(undefined, {}).config.cloud, {});
  assert.equal(resolveConfig({ edition: "cloud" }, {}).config.edition, "cloud");
  assert.equal(resolveConfig({ edition: "cloud" }, { SM_EDITION: "self-host" }).config.edition, "self-host");
  assert.equal(resolveConfig(undefined, { SM_EDITION: "cloud" }).config.edition, "cloud");
  const bad = resolveConfig({ edition: "enterprise" }, {});
  assert.equal(bad.config.edition, "self-host");
  assert.ok(bad.checks.some((c) => c.key === "edition"));
  const r = resolveConfig({ cloud: { beta: { inviteOnly: false, cap: 50 }, stripeSecretKey: "sk_live_x" } }, {});
  assert.deepEqual(r.config.cloud, { beta: { inviteOnly: false, cap: 50 } });
  assert.ok(r.checks.some((c) => c.level === "error" && c.key === "cloud.stripeSecretKey"));
  // Keys inside `cloud` are the cloud package's to check, not the core's.
  assert.ok(!r.checks.some((c) => c.key === "cloud.beta"));
});

const SET: MigrationSet = { namespace: "extra", list: [{ id: 1, name: "things", sql: "create table if not exists extra_things (id text primary key);" }] };

test("migrate: an edition's set runs after the core, in its own ledger, once", async () => {
  const pg = new PGlite();
  const first = await migrate(pg, MIGRATIONS, [SET]);
  assert.deepEqual(first.applied.slice(-1), ["extra:0001_things"]);
  assert.equal(first.applied.length, MIGRATIONS.length + 1);
  // The core's ledger is exactly as without the edition; the set's rows are under its namespace.
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from schema_migrations")).rows[0].n, MIGRATIONS.length);
  assert.deepEqual((await pg.query("select namespace, id, name, checksum from edition_migrations")).rows, [{ namespace: "extra", id: 1, name: "things", checksum: checksum(SET.list[0].sql) }]);
  assert.deepEqual(await migrate(pg, MIGRATIONS, [SET]), { applied: [], changed: [], unknown: [] });
  // An edited set migration is reported, not run again.
  const edited = { ...SET, list: [{ ...SET.list[0], sql: SET.list[0].sql + "\n-- changed" }] };
  assert.deepEqual((await migrate(pg, MIGRATIONS, [edited])).changed, ["extra:0001_things"]);
  // Without the edition the core runs as before, and its ledger is untouched by the set's.
  assert.deepEqual(await migrate(pg), { applied: [], changed: [], unknown: [] });
});

test("migrate: a copy without an edition never gets the edition ledger", async () => {
  const pg = new PGlite();
  await migrate(pg);
  assert.equal((await pg.query<{ t: string | null }>("select to_regclass('edition_migrations')::text as t")).rows[0].t, null);
  assert.equal(allSignature([]), listSignature());
  assert.notEqual(allSignature([SET]), listSignature());
  assert.match(setProblem({ namespace: "core", list: SET.list })!, /not "core"/);
  assert.match(setProblem({ namespace: "x", list: [{ ...SET.list[0], id: 2 }] })!, /number them/);
  await assert.rejects(migrate(new PGlite(), MIGRATIONS, [{ namespace: "Bad-Name", list: SET.list }]), /snake_case/);
});

test("mailbox limit: a link is refused when the account's inboxes are all in use", async () => {
  const pg = new PGlite();
  await migrate(pg);
  const run = (sql: string, p: unknown[]) => pg.query(sql, p).then((r) => r.rows);
  const A = "default";
  await run("insert into account_members (owner_email) values ($1) on conflict do nothing", ["me@example.com"]);
  for (const e of ["me@example.com", "two@example.com", "three@example.com", "four@example.com"]) await run("insert into google_accounts (email, refresh_token_enc) values ($1, 'enc')", [e]);
  const link = (inbox: string, limit: number) => run(LINK_WITHIN_SQL, ["me@example.com", inbox, limit, A]).then((r) => r.length > 0);
  const n = async () => ((await run(MAILBOX_COUNT_SQL, [A])) as { n: number }[])[0].n;
  assert.equal(await n(), 1); // the sign-in's own
  assert.equal(await link("two@example.com", 3), true);
  assert.equal(await link("three@example.com", 3), true);
  assert.equal(await n(), 3);
  assert.equal(await link("four@example.com", 3), false);
  // Linking one the account already has is fine at the limit; its own sign-in never counts twice.
  assert.equal(await link("two@example.com", 3), true);
  assert.equal(await link("me@example.com", 3), true);
  assert.equal(await n(), 3);
  // The refused inbox's tokens go; a linked one's stay.
  await run(UNLINKED_TOKENS_SQL, ["four@example.com", A, false]);
  await run(UNLINKED_TOKENS_SQL, ["two@example.com", A, false]);
  assert.deepEqual(((await run("select email from google_accounts order by email", [])) as { email: string }[]).map((r) => r.email), ["me@example.com", "three@example.com", "two@example.com"]);
  // Without a limit the old insert runs.
  await run(LINK_SQL, ["me@example.com", "four@example.com"]);
  assert.equal(await n(), 4);
  assert.match(mailboxLimitMessage(1), /room for 1 inbox,/);
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|mjs)$/.test(f) ? [p] : [];
  });
}

test("the core never imports the cloud package; only lib/editionserver.ts loads the edition module", () => {
  for (const f of [...files(join(ROOT, "lib")), ...files(join(ROOT, "app")), ...files(join(ROOT, "components")), join(ROOT, "instrumentation.ts")]) {
    const src = readFileSync(f, "utf8");
    const rel = f.slice(ROOT.length + 1);
    assert.doesNotMatch(src, /from\s+["'][./]*cloud\/|from\s+["']@angelmail\/cloud|import\(["'][./]*cloud\//, `${rel} imports the private cloud package; use the edition (lib/edition.ts)`);
    if (rel !== "lib/editionserver.ts" && rel !== "lib/edition-module.d.ts") assert.doesNotMatch(src, /["']@angelmail\/edition["']/, `${rel} loads the edition module; call lib/editionserver.ts edition() instead`);
  }
});

test("the core typechecks with the edition alias on the no-op and cloud/ left out (npm run typecheck:core)", () => {
  const out = (() => {
    try {
      execFileSync(join(ROOT, "node_modules", ".bin", "tsc"), ["--noEmit", "-p", "tsconfig.core.json"], { cwd: ROOT, stdio: "pipe" });
      return "";
    } catch (e) {
      return String((e as { stdout?: Buffer }).stdout || e);
    }
  })();
  assert.equal(out, "", out.slice(0, 2000));
  const core = JSON.parse(readFileSync(join(ROOT, "tsconfig.core.json"), "utf8"));
  assert.ok(core.exclude.includes("cloud"));
  // next.config.ts falls back to the no-op when cloud/ is absent or SM_CORE_ONLY=1.
  assert.match(readFileSync(join(ROOT, "next.config.ts"), "utf8"), /SM_CORE_ONLY !== "1" && existsSync\(join\(import\.meta\.dirname, "cloud", "index\.ts"\)\) \? "\.\/cloud\/index\.ts" : "\.\/lib\/edition-none\.ts"/);
});

test("self-host routing is exactly today's: homePolicy and HOME_TABLE, no house keys, env keys count as the owner's", async () => {
  const e = selfHostEdition({});
  for (const demo of [false, true]) {
    const r = await e.gateway.routing("me@example.com", { engines: DEFAULT_ENGINES, demo });
    assert.deepEqual(r.policy, homePolicy(DEFAULT_ENGINES, demo));
    assert.equal(r.table, HOME_TABLE);
    assert.equal(r.houseFallback, false);
    assert.equal(r.envKeys, true);
  }
  // A call on Sterling's keys can't happen here.
  await assert.rejects(e.gateway.ask("me@example.com", { keys: "house" } as Attempt, { system: "", user: "", schema: {} }), /aren't set up on this server/);
});
