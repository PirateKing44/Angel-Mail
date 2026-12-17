import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_NAME, CreateError, DEFAULT_REPO, create, envText, keepPath, nextSteps, parseOptions, targetProblem } from "./index.mjs";

const PINNED = { secret: () => "S".repeat(44), hexSecret: () => "ab".repeat(24) };

test("options: defaults, docker, checked values", () => {
  const o = parseOptions(["my-mail"]);
  assert.equal(o.dir, "my-mail");
  assert.equal(o.docker, false);
  assert.equal(o.url, "http://localhost:3400");
  assert.equal(o.email, undefined);
  assert.equal(o.from, DEFAULT_REPO);
  assert.match(DEFAULT_REPO, /^https:\/\/github\.com\/[^/]+\/Angel-Mail\.git$/, "the public repo, which anyone can clone");
  const d = parseOptions(["x", "--docker", "--port", "8080", "--email", "Me@Example.com", "--from", "../repo", "-y"]);
  assert.deepEqual([d.docker, d.port, d.url, d.email, d.from, d.yes], [true, 8080, "http://localhost:8080", "me@example.com", "../repo", true]);
  assert.equal(parseOptions(["x", "--url", "https://mail.example.com/inbox"]).url, "https://mail.example.com");
  assert.equal(parseOptions([]).dir, "angel-mail");
  assert.equal(parseOptions(["--help"]).help, true);
  for (const bad of [["a", "b"], ["../up"], ["x", "--port", "99999"], ["x", "--url", "ftp://x"], ["x", "--email", "nope"], ["my mail"]]) {
    assert.throws(() => parseOptions(bad), CreateError, bad.join(" "));
  }
});

test("env file: secrets generated, Google left for /setup, Docker adds Postgres and the port", () => {
  const local = envText({ docker: false, url: "http://localhost:3400", port: 3400, email: "me@example.com", date: "2026-11-01" }, PINNED);
  assert.match(local, /^APP_URL=http:\/\/localhost:3400$/m);
  assert.match(local, /^ALLOWED_EMAILS=me@example\.com$/m);
  assert.match(local, /^GOOGLE_CLIENT_ID=$/m);
  assert.match(local, /^GOOGLE_CLIENT_SECRET=$/m);
  for (const k of ["SESSION_SECRET", "CRON_SECRET"]) assert.match(local, new RegExp(`^${k}=S{44}$`, "m"));
  assert.match(local, /^ENCRYPTION_KEY=k1:S{44}$/m);
  assert.ok(!local.includes("POSTGRES_PASSWORD"));
  const docker = envText({ docker: true, url: "http://localhost:8080", port: 8080, date: "2026-11-01" }, PINNED);
  assert.match(docker, /^ALLOWED_EMAILS=$/m);
  assert.match(docker, /^POSTGRES_PASSWORD=[0-9a-f]{48}$/m);
  assert.match(docker, /^PORT=8080$/m);
  // Real secrets are long and different each time.
  const a = envText({ docker: true, url: "http://localhost:3400", port: 3400 });
  const b = envText({ docker: true, url: "http://localhost:3400", port: 3400 });
  const session = (t) => /^SESSION_SECRET=(.+)$/m.exec(t)[1];
  assert.ok(session(a).length >= 43);
  assert.notEqual(session(a), session(b));
});

test("the copy leaves out dependencies, builds, local data and secrets", () => {
  for (const p of ["package.json", "lib/db.ts", ".env.example", "docs/x.md"]) assert.equal(keepPath(p), true, p);
  for (const p of ["node_modules/x", ".next/a", "_local/db/x", ".git/HEAD", ".env", ".env.local", "lib/.env.production", "ops/a.md", "ios/x/xcuserdata/y"]) assert.equal(keepPath(p), false, p);
});

test("next steps name the commands and end at /setup", () => {
  const npm = nextSteps({ dir: "my-mail", docker: false, url: "http://localhost:3400" });
  assert.match(npm, /cd my-mail/);
  assert.match(npm, /npm install/);
  assert.match(npm, /npm run dev/);
  assert.match(npm, /http:\/\/localhost:3400\/setup/);
  assert.match(npm, /ALLOWED_EMAILS/);
  assert.match(npm, /docs\/REFERENCE\.md/);
  const docker = nextSteps({ dir: "my-mail", docker: true, url: "http://localhost:3400", email: "me@example.com" });
  assert.match(docker, /docker compose up -d --build/);
  assert.ok(!docker.includes("ALLOWED_EMAILS"));
});

test("create: copies a folder, writes the env file once, never into a used folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "create-sm-"));
  try {
    const tpl = join(root, "tpl");
    mkdirSync(join(tpl, "lib"), { recursive: true });
    mkdirSync(join(tpl, "node_modules", "x"), { recursive: true });
    writeFileSync(join(tpl, "package.json"), "{}");
    writeFileSync(join(tpl, "angel.config.ts"), "export default {};");
    writeFileSync(join(tpl, "lib", "a.ts"), "x");
    writeFileSync(join(tpl, ".env.local"), "SESSION_SECRET=the-template-owners");
    writeFileSync(join(tpl, ".env.example"), "APP_URL=");

    const dir = join(root, "mine");
    const out = [];
    const r = await create({ dir, docker: false, url: "http://localhost:3400", port: 3400, email: "me@example.com", from: tpl, yes: true }, { log: (s) => out.push(s) });
    assert.equal(r.how, "copied");
    assert.ok(existsSync(join(dir, "lib", "a.ts")));
    assert.ok(existsSync(join(dir, ".env.example")));
    assert.ok(!existsSync(join(dir, "node_modules")));
    const env = readFileSync(join(dir, ".env.local"), "utf8");
    assert.ok(!env.includes("the-template-owners"));
    assert.match(env, /^ALLOWED_EMAILS=me@example\.com$/m);
    assert.equal(statSync(join(dir, ".env.local")).mode & 0o777, 0o600);
    assert.match(out.join("\n"), new RegExp(`${APP_NAME} is in`));

    await assert.rejects(create({ dir, docker: false, url: "http://localhost:3400", port: 3400, from: tpl, yes: true }, { log: () => {} }), /already has files/);
    await assert.rejects(create({ dir: join(root, "other"), docker: false, url: "http://localhost:3400", port: 3400, from: join(root, "nothing"), yes: true }, { log: () => {} }), /isn't a copy/);

    // A git source runs `git clone --depth 1` (stubbed here: no network in tests).
    const calls = [];
    const fake = (cmd, args) => {
      calls.push([cmd, ...args]);
      mkdirSync(args.at(-1), { recursive: true });
      return { status: 0 };
    };
    const cloned = await create({ dir: join(root, "cloned"), docker: true, url: "http://localhost:3400", port: 3400, from: "https://example.com/app.git", branch: "main", yes: true }, { log: () => {}, run: fake });
    assert.equal(cloned.how, "cloned");
    assert.deepEqual(calls[0].slice(0, 6), ["git", "clone", "--depth", "1", "--branch", "main"]);
    assert.ok(existsSync(join(root, "cloned", ".env")));
    assert.equal(targetProblem(join(root, "nowhere")), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// npm 11 drops a bin path written "./index.mjs" when it publishes, and `npx create-angel-mail` then
// runs nothing (found on the first publish, 2026-12-02). The file is executable and starts with a shebang.
test("the command survives npm publish: a plain bin path to an executable file", () => {
  const dir = new URL(".", import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL("package.json", dir), "utf8"));
  assert.deepEqual(pkg.bin, { "create-angel-mail": "index.mjs" });
  assert.ok(pkg.files.includes("index.mjs"));
  assert.match(readFileSync(new URL("index.mjs", dir), "utf8"), /^#!\/usr\/bin\/env node\n/);
});
