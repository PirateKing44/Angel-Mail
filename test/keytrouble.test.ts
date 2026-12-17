import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS, migrate } from "../lib/migrations.ts";
import { selfHostNotice } from "../lib/edition.ts";
import { DROP_SETTING_SQL, MERGE_SETTING_SQL, SHUT, TROUBLE, brokenId, brokenKey, isShut, keyTrouble } from "../lib/keytrouble.ts";
import { providerError } from "../lib/ai.ts";
import { cleanMailSettings } from "../lib/inboxrules.ts";

const err = (status: number, message = "") => Object.assign(new Error(message), { status });

test("only the key's own failures count: refused or out of credit, never a busy provider or a wrong model", () => {
  assert.equal(keyTrouble(err(401)), "refused");
  assert.equal(keyTrouble(err(400, "API key not valid. Please pass a valid API key.")), "refused");
  assert.equal(keyTrouble(err(402)), "credit");
  assert.equal(keyTrouble(err(400, "Your credit balance is too low to access the Anthropic API.")), "credit");
  assert.equal(keyTrouble(err(429, `GPT: ${providerError(429, '{"error":{"message":"You exceeded your current quota"}}')}`)), "credit");
  // A plain rate limit says "rate limited or out of credit" in our own words: not the key.
  assert.equal(keyTrouble(err(429, `GPT: ${providerError(429, "{}")}`)), null);
  for (const e of [err(403, "Country not supported"), err(404), err(500), err(529), new Error("fetch failed"), new Error("The model declined this"), null, undefined]) assert.equal(keyTrouble(e), null);
});

test("a failed key is remembered until it works or is replaced; closing a notice sticks; Inbox settings are untouched", async () => {
  const pg = new PGlite();
  await migrate(pg, MIGRATIONS);
  const run = (sql: string, p: unknown[] = []) => pg.query(sql, p).then((r) => r.rows as { settings: Record<string, unknown> }[]);
  const now = async () => (await run("select settings from mail_settings where owner_email = 'me@example.com'"))[0]?.settings;
  const states = [{ id: "anthropic", name: "Anthropic", set: true, last4: "Zk9A" }];
  // No settings row yet, then one with the owner's Inbox settings in it.
  await run(MERGE_SETTING_SQL, ["me@example.com", TROUBLE, JSON.stringify({ anthropic: { why: "refused", last4: "Zk9A" } })]);
  const b = brokenKey(await now(), states)!;
  assert.deepEqual(b, { id: "anthropic", name: "Anthropic", last4: "Zk9A", why: "refused" });
  await run("update mail_settings set settings = settings || '{\"undoSendSeconds\": 20, \"sentWith\": false}'::jsonb");
  await run(MERGE_SETTING_SQL, ["me@example.com", TROUBLE, JSON.stringify({ openai: { why: "credit", last4: "1111" } })]);
  assert.equal(isShut(await now(), brokenId(b)), false);
  await run(MERGE_SETTING_SQL, ["me@example.com", SHUT, JSON.stringify({ [brokenId(b)]: true })]);
  assert.equal(isShut(await now(), brokenId(b)), true);
  assert.equal(cleanMailSettings(await now()).undoSendSeconds, 20);
  assert.equal(cleanMailSettings(await now()).sentWith, false);
  // A new key isn't blamed for the old one; a removed one isn't mentioned; another failure is a new notice.
  assert.equal(brokenKey(await now(), [{ ...states[0], last4: "New1" }]), null);
  assert.equal(brokenKey(await now(), [{ ...states[0], set: false }]), null);
  assert.equal(isShut(await now(), brokenId({ ...b, why: "credit" })), false);
  // It works again.
  await run(DROP_SETTING_SQL, ["me@example.com", TROUBLE, "anthropic"]);
  assert.equal(brokenKey(await now(), states), null);
  assert.deepEqual((await now())[TROUBLE], { openai: { why: "credit", last4: "1111" } });
  await run(DROP_SETTING_SQL, ["nobody@example.com", TROUBLE, "anthropic"]);
});

test("a server of one's own: add a key, re-add one that failed, or the hosted plan", () => {
  assert.equal(selfHostNotice({ broken: null, noAi: false }), null);
  const none = selfHostNotice({ broken: null, noAi: true });
  assert.deepEqual(none?.actions.map((a) => a.label), ["Add my key", "Use the hosted plan, AI included"]);
  const bad = selfHostNotice({ broken: { id: "openai", name: "OpenAI", last4: "1111", why: "credit" }, noAi: false });
  assert.equal(bad?.text, "Your OpenAI key is out of credit.");
  assert.deepEqual(bad?.actions, [{ label: "Re-add my key", href: "/?panel=ai" }, { label: "Use the hosted plan, AI included", href: "https://angelmail.io", buy: true }]);
});
