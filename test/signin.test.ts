import { test } from "node:test";
import assert from "node:assert/strict";
import { GOOGLE_SCOPES, hasAnyone, mayUse, readAllowList, redirectUriFor } from "../lib/signin.ts";

test("addresses: exact, any case, and as before with no domains", () => {
  const a = readAllowList({ ALLOWED_EMAILS: " Owner@Example.com, second@example.org ,," });
  assert.deepEqual(a.emails, ["owner@example.com", "second@example.org"]);
  assert.equal(mayUse("owner@example.com", a, false), true);
  assert.equal(mayUse("OWNER@example.com", a, true), true);
  assert.equal(mayUse("other@example.com", a, true), false);
  assert.equal(mayUse("", a, true), false);
  assert.equal(hasAnyone(readAllowList({})), false);
});

test("domains: verified accounts at the domain only", () => {
  const a = readAllowList({ ALLOWED_DOMAINS: "@Company.com, company.com, team.company.org" });
  assert.deepEqual(a.domains, ["company.com", "team.company.org"]);
  assert.equal(hasAnyone(a), true);
  assert.equal(mayUse("ana@company.com", a, true), true);
  assert.equal(mayUse("ana@company.com", a, false), false);
  assert.equal(mayUse("ana@sub.company.com", a, true), false);
  assert.equal(mayUse("ana@company.com.evil.io", a, true), false);
  assert.equal(mayUse("company.com", a, true), false);
});

test("public mail domains and junk are refused, never used", () => {
  const a = readAllowList({ ALLOWED_DOMAINS: "gmail.com, Outlook.com, not a domain, ok.dev" });
  assert.deepEqual(a.domains, ["ok.dev"]);
  assert.deepEqual(a.refused.map((r) => r.domain), ["gmail.com", "outlook.com", "not a domain"]);
  assert.equal(mayUse("someone@gmail.com", a, true), false);
});

test("the redirect URI and the scopes Google is asked for", () => {
  assert.equal(redirectUriFor("https://mail.example.com/"), "https://mail.example.com/api/auth/callback");
  assert.ok(GOOGLE_SCOPES.includes("https://mail.google.com/"));
  assert.ok(GOOGLE_SCOPES.includes("https://www.googleapis.com/auth/calendar.events"));
});
