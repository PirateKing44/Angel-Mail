import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { envSecrets, logLine, redact, redactText } from "../lib/log.ts";

const ROOT = join(import.meta.dirname, "..");
const SESSION = "s3ssion-secret-value-that-is-at-least-32-chars";
const SECRETS = envSecrets({ SESSION_SECRET: SESSION, GOOGLE_CLIENT_SECRET: "GOCSPX-abcdefghijklmnop", CRON_SECRET: "x" });

// Things that must never reach a log line, in the shapes they really have.
const LEAKS = [
  "smt_9aQ3xZbL0pVw7Rk2mN5tY8uI1oE4sD6fG",
  "smw_Hk2jL4mN6pQ8rS0tU2vW4xY6zA8bC0dE2",
  "sma_Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp9",
  "smr_Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk1",
  "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
  "sk-proj-AbCdEfGhIjKlMnOpQrSt",
  "sk-or-v1-0123456789abcdef0123",
  "ya29.a0AfB_byC1d2E3f4G5h6I7j8K9l0M",
  "1//0gAbCdEfGhIjKlMnOpQrStUvWxYz-0123456789",
  "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..aBcD.eFgH.iJkL",
  "postgres://user:pa55word@ep-cool-db.neon.tech/neondb?sslmode=require",
  "GOCSPX-abcdefghijklmnop",
  SESSION,
];

test("known secret shapes are cut out of any string", () => {
  for (const s of LEAKS) {
    const out = redactText(`before ${s} after`, SECRETS);
    assert.ok(!out.includes(s), `leaked: ${s} → ${out}`);
    assert.ok(out.startsWith("before ") && out.endsWith(" after"), out);
  }
  assert.equal(redactText("Authorization: Bearer abc.def-123", SECRETS), "Authorization: Bearer [redacted]");
  assert.equal(redactText("cookie sm_session=eyJabc.def; sm_owner=1", SECRETS), "cookie sm_session=[redacted]; sm_owner=[redacted]");
});

test("the SESSION_SECRET value is cut wherever it appears, short values are not", () => {
  assert.ok(!redactText(`key=${SESSION}!`, SECRETS).includes(SESSION));
  // CRON_SECRET "x" is too short to hunt for: it would cut every x.
  assert.equal(redactText("box", SECRETS), "box");
});

test("addresses keep a letter and the domain", () => {
  assert.equal(redactText("from alex@example.com to b.c+d@mail.co.uk", SECRETS), "from a…@example.com to b…@mail.co.uk");
});

test("fields named like secrets or mail content are dropped, ids stay", () => {
  const out = redact(
    { tokenId: "tok_1", token: "anything", headers: { authorization: "x", cookie: "y" }, body: "Dear Bob", html: "<p>hi</p>", subject: "Pricing", refresh_token: "1//x", key_enc: "e", account: "alex@example.com", ms: 12, ok: true },
    SECRETS,
  ) as Record<string, unknown>;
  assert.deepEqual(out, {
    tokenId: "tok_1",
    token: "[redacted]",
    headers: { authorization: "[redacted]", cookie: "[redacted]" },
    body: "[redacted]",
    html: "[redacted]",
    subject: "[redacted]",
    refresh_token: "[redacted]",
    key_enc: "[redacted]",
    account: "a…@example.com",
    ms: 12,
    ok: true,
  });
});

test("errors are logged as name, message, status and a short stack, redacted", () => {
  const e = Object.assign(new Error(`Google token error for alex@example.com with ${LEAKS[7]}`), { status: 401 });
  const line = JSON.parse(logLine("error", "google", { error: e }, 0, SECRETS));
  assert.equal(line.level, "error");
  assert.equal(line.event, "google");
  assert.equal(line.t, "1970-01-01T00:00:00.000Z");
  assert.equal(line.error.status, 401);
  assert.equal(line.error.message, "Google token error for a…@example.com with ya29.[redacted]");
  assert.equal(typeof line.error.stack, "string");
});

test("no known secret can reach a log line, however it is passed", () => {
  for (const s of LEAKS) {
    const shapes: Record<string, unknown>[] = [
      { note: s },
      { detail: `x ${s} y` },
      { list: [s] },
      { nested: { deeper: { value: s } } },
      { error: new Error(`failed: ${s}`) },
      { error: Object.assign(new Error("wrapped"), { cause: new Error(s) }) },
      { [s]: 1 },
    ];
    for (const f of shapes) {
      const line = logLine("warn", `event ${s}`, f, 0, SECRETS);
      assert.ok(!line.includes(s), `leaked ${s} in ${line}`);
      JSON.parse(line);
    }
  }
});

// Server code: lib/ and app/, minus client components.
function serverFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...serverFiles(p));
    else if (/\.tsx?$/.test(name) && !/^\s*["']use client["']/.test(readFileSync(p, "utf8"))) out.push(p);
  }
  return out;
}
const SERVER = [...serverFiles(join(ROOT, "lib")), ...serverFiles(join(ROOT, "app")), join(ROOT, "instrumentation.ts")];

test("server code logs through lib/log.ts, not console", () => {
  const bad: string[] = [];
  for (const p of SERVER) {
    if (p.endsWith(join("lib", "log.ts"))) continue;
    readFileSync(p, "utf8")
      .split("\n")
      .forEach((l, i) => /\bconsole\.(log|info|warn|error|debug|trace|dir)\s*\(/.test(l) && bad.push(`${relative(ROOT, p)}:${i + 1}: ${l.trim()}`));
  }
  assert.deepEqual(bad, [], "use log.info / log.warn / log.error from lib/log.ts");
});

test("no server code logs a request body", () => {
  const BODY = /\b(req|request)\.(json|text|formData|arrayBuffer|blob)\s*\(|\b(req|request)\.body\b|\bformOf\s*\(/;
  const bad: string[] = [];
  for (const p of SERVER) {
    const src = readFileSync(p, "utf8");
    for (const m of src.matchAll(/\b(console\.\w+|log\.(info|warn|error))\s*\(/g)) {
      // The call's arguments, up to the matching parenthesis.
      let depth = 0;
      let end = m.index! + m[0].length - 1;
      for (; end < src.length; end++) {
        if (src[end] === "(") depth++;
        else if (src[end] === ")" && --depth === 0) break;
      }
      const call = src.slice(m.index!, end + 1);
      if (BODY.test(call)) bad.push(`${relative(ROOT, p)}: ${call.slice(0, 120)}`);
    }
  }
  assert.deepEqual(bad, [], "never log what a request carries");
});
