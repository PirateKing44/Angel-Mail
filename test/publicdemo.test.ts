import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_REPO_URL, DEFAULT_RESET_MINUTES, PUBLIC_DEMO_LIMITS, demoLimit, nextReset, publicDemo, publicDemoChecks, resetNote, resetSlot } from "../lib/publicdemo.ts";
import { DEFAULT_LIMITS } from "../lib/ratelimit.ts";

test("public demo: only with DEMO_PUBLIC=1 on a server that runs the demo", () => {
  assert.equal(publicDemo({ DEMO_PUBLIC: "1" }, false).on, false);
  assert.equal(publicDemo({}, true).on, false);
  const p = publicDemo({ DEMO_PUBLIC: "1" }, true);
  assert.deepEqual(p, { on: true, resetMinutes: DEFAULT_RESET_MINUTES, repoUrl: DEFAULT_REPO_URL, signUpUrl: null, mcp: true });
  assert.equal(publicDemo({ DEMO_PUBLIC: "1", DEMO_PUBLIC_MCP: "0" }, true).mcp, false);
});

test("public demo: the reset interval and links are checked", () => {
  assert.equal(publicDemo({ DEMO_RESET_MINUTES: "60" }, true).resetMinutes, 60);
  for (const bad of ["2", "0", "abc", "100000", "7.5"]) assert.equal(publicDemo({ DEMO_RESET_MINUTES: bad }, true).resetMinutes, DEFAULT_RESET_MINUTES, bad);
  assert.equal(publicDemo({ DEMO_SIGNUP_URL: "https://app.example.com/?ref=demo" }, true).signUpUrl, "https://app.example.com/?ref=demo");
  assert.equal(publicDemo({ DEMO_SIGNUP_URL: "/welcome" }, true).signUpUrl, "/welcome");
  for (const bad of ["http://app.example.com", "javascript:alert(1)", "//evil.example", "not a url"]) assert.equal(publicDemo({ DEMO_SIGNUP_URL: bad }, true).signUpUrl, null, bad);
  assert.equal(publicDemo({ DEMO_REPO_URL: "http://x.example" }, true).repoUrl, DEFAULT_REPO_URL);
  assert.equal(publicDemo({ DEMO_REPO_URL: "https://git.example/fork" }, true).repoUrl, "https://git.example/fork");
});

test("public demo: every server agrees on the reset slot", () => {
  const t = Date.UTC(2026, 10, 1, 12, 44, 10);
  assert.equal(resetSlot(t, 30), Date.UTC(2026, 10, 1, 12, 30));
  assert.equal(nextReset(t, 30), Date.UTC(2026, 10, 1, 13, 0));
  assert.equal(resetSlot(Date.UTC(2026, 10, 1, 13, 0), 30), Date.UTC(2026, 10, 1, 13, 0));
  assert.equal(resetNote(t, 30), "Starts over in 16 min");
  assert.equal(resetNote(Date.UTC(2026, 10, 1, 12, 59, 59), 30), "Starts over in 1 min");
});

test("public demo: per-IP limits are capped and can't be switched off; elsewhere nothing changes", () => {
  assert.deepEqual(demoLimit("mcp", DEFAULT_LIMITS.mcp, true), PUBLIC_DEMO_LIMITS.mcp);
  assert.deepEqual(demoLimit("mcp", null, true), PUBLIC_DEMO_LIMITS.mcp);
  // A stricter configured limit stays.
  assert.deepEqual(demoLimit("mcp", { max: 10, seconds: 60 }, true), { max: 10, seconds: 60 });
  // Per-owner limits stay as configured (every visitor is the same owner).
  assert.deepEqual(demoLimit("send", DEFAULT_LIMITS.send, true), DEFAULT_LIMITS.send);
  assert.equal(demoLimit("send", null, true), null);
  assert.deepEqual(demoLimit("mcp", DEFAULT_LIMITS.mcp, false), DEFAULT_LIMITS.mcp);
  assert.equal(demoLimit("mcp", null, false), null);
});

test("public demo: the boot lines name keys that don't belong, never their values", () => {
  assert.deepEqual(publicDemoChecks({}, true), []);
  assert.equal(publicDemoChecks({ DEMO_PUBLIC: "1" }, false)[0].level, "warn");
  const lines = publicDemoChecks({ DEMO_PUBLIC: "1", ANTHROPIC_API_KEY: "sk-ant-secret-value" }, true);
  assert.equal(lines[0].level, "info");
  assert.equal(lines[1].level, "warn");
  assert.match(lines[1].message, /ANTHROPIC_API_KEY/);
  assert.doesNotMatch(JSON.stringify(lines), /secret-value/);
});

test("public demo: the refusals are wired where outside services could be reached", () => {
  const has = (f: string, s: string) => assert.ok(readFileSync(f, "utf8").includes(s), `${f} should have ${s}`);
  has("lib/safefetch.ts", "PUBLIC_DEMO_OFF.fetch");
  has("app/api/ai/route.ts", 'refuseInPublicDemo("aiKeys")');
  has("app/api/uploads/route.ts", 'refuseInPublicDemo("uploads")');
  has("app/api/uploads/local/route.ts", 'refuseInPublicDemo("uploads")');
  has("app/mcp/route.ts", "PUBLIC_DEMO_OFF.mcp");
  has("lib/limiter.ts", "demoLimit(");
  has("lib/skillhost.ts", "envKeys: false");
  has("app/api/me/route.ts", "demoResetSoon()");
  has("app/api/threads/route.ts", "demoResetSoon()");
});
