import { test } from "node:test";
import assert from "node:assert/strict";
import { healthReport, statusLines, statusPageUrl, versionOf, type HealthFacts } from "../lib/health.ts";

const OK: HealthFacts = {
  version: "0.1.0",
  demo: false,
  database: { ok: true, engine: "postgres", ms: 4 },
  migrations: { tracked: true, applied: 2, latest: "0002_rate_limits", upToDate: true },
  mail: { gmail: true },
  jobs: { present: true, waitingSeconds: 0 },
};

test("version: the package version plus a short commit when one is known", () => {
  assert.equal(versionOf({}, "0.1.0"), "0.1.0");
  assert.equal(versionOf({ VERCEL_GIT_COMMIT_SHA: "0e2ef6b1234567890abcdef0123456789abcdef0" }, "0.1.0"), "0.1.0+0e2ef6b12345");
  assert.equal(versionOf({ SM_BUILD_SHA: "86b5797" }, "0.1.0"), "0.1.0+86b5797");
  assert.equal(versionOf({ GIT_SHA: "not a sha; rm -rf" }, "0.1.0"), "0.1.0");
});

test("200 when it can serve mail, 503 when the database, the mail setup or the migrations aren't there", () => {
  assert.equal(healthReport(OK).status, 200);
  assert.equal(healthReport({ ...OK, database: { ok: false, engine: "postgres" } }).status, 503);
  assert.equal(healthReport({ ...OK, mail: { gmail: false } }).status, 503);
  assert.equal(healthReport({ ...OK, demo: true, mail: { gmail: false } }).status, 200);
  assert.equal(healthReport({ ...OK, migrations: { tracked: true, applied: 1, latest: "0001_baseline", upToDate: false } }).status, 503);
  assert.equal(healthReport({ ...OK, migrations: { tracked: false } }).status, 200);
  // A worker that is off isn't a failure.
  assert.equal(healthReport({ ...OK, jobs: { present: true, waitingSeconds: 900 } }).status, 200);
});

test("the answer carries no addresses, secrets or counts of mail", () => {
  const text = JSON.stringify(healthReport(OK).body);
  assert.ok(!/@|secret|token|key/i.test(text), text);
  assert.deepEqual(Object.keys(healthReport(OK).body).sort(), ["database", "demo", "jobs", "mail", "migrations", "ok", "version"]);
});

test("/status reads only the health body: one line per part, nothing else", () => {
  const ok = healthReport({
    version: "0.1.0+abc1234",
    demo: false,
    database: { ok: true, engine: "postgres", ms: 7 },
    migrations: { tracked: true, applied: 8, latest: "0008_audit_log", upToDate: true },
    mail: { gmail: true },
    jobs: { present: true, waitingSeconds: 0 },
  }).body;
  const v = statusLines(ok);
  assert.equal(v.overall, "ok");
  assert.deepEqual(v.lines.map((l) => [l.part, l.state]), [["Server", "ok"], ["Database", "ok"], ["Schema", "ok"], ["Mail", "ok"], ["AI jobs", "ok"]]);
  assert.equal(v.lines[0].note, "Version 0.1.0+abc1234");
  // A waiting migration is worth a look; no database is down; no answer at all is down.
  assert.equal(statusLines({ ...ok, migrations: { tracked: true, upToDate: false } }).overall, "warn");
  assert.equal(statusLines({ ...ok, database: { ok: false } }).overall, "down");
  assert.deepEqual(statusLines(null), { overall: "down", lines: [{ part: "Server", state: "down", note: "Doesn't answer" }] });
  // The demo has no mail line; jobs waiting over an hour is a warning.
  assert.ok(!statusLines({ ...ok, demo: true }).lines.some((l) => l.part === "Mail"));
  assert.equal(statusLines({ ...ok, jobs: { present: true, waitingSeconds: 7200 } }).lines.at(-1)!.state, "warn");
});

test("STATUS_PAGE_URL: an outside status page, https only", () => {
  assert.equal(statusPageUrl({}), null);
  assert.equal(statusPageUrl({ STATUS_PAGE_URL: "https://status.example.com" }), "https://status.example.com/");
  assert.equal(statusPageUrl({ STATUS_PAGE_URL: "http://status.example.com" }), null);
  assert.equal(statusPageUrl({ STATUS_PAGE_URL: "javascript:alert(1)" }), null);
});
