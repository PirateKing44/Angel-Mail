import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  AI_SCHEMA,
  PROVIDERS,
  callCost,
  chatRequest,
  checkRequest,
  cleanBase,
  cleanKey,
  cleanModelId,
  cleanProfileChoice,
  cleanRef,
  DRAFT_DEFAULT,
  OPENROUTER_ROUTING,
  anthropicCost,
  cleanDraftChoice,
  kindOf,
  nextEndpoint,
  keyHeaders,
  keyLast4,
  keyWarning,
  maskKey,
  modelChoices,
  openrouterCredit,
  openrouterPrice,
  parseJsonText,
  parseRef,
  providerError,
  readAnswer,
  resolveModel,
  resolveProfile,
  type ProviderState,
} from "../lib/ai.ts";
import { costUsd, estimate, modelInfo } from "../lib/autotriage.ts";

const state = (id: ProviderState["id"], over: Partial<ProviderState> = {}): ProviderState => ({
  id,
  kind: kindOf(id)!,
  name: PROVIDERS.find((p) => p.id === kindOf(id))!.name,
  set: true,
  source: "saved",
  last4: "abcd",
  base: "",
  model: "",
  price: null,
  info: "",
  checkedAt: null,
  checkError: null,
  ...over,
});
// Fake keys are put together at run time so secret scanners don't take them for real ones.
const fake = (prefix: string, tail: string) => [prefix, "x".repeat(12), tail].join("");
const none: ProviderState[] = PROVIDERS.map((p) => state(p.id, { set: false, source: null, last4: "" }));

test("keys are only ever shown as their last 4", () => {
  const key = fake("sk-or-v1-", "WXYZ");
  assert.equal(keyLast4(key), "WXYZ");
  assert.equal(maskKey(keyLast4(key)), "••••WXYZ");
  assert.ok(!maskKey(keyLast4(key)).includes("sk-or"));
  assert.equal(keyLast4("short"), "", "a short string gives nothing away");
  assert.equal(maskKey(""), "••••");
});

test("pasted keys are tidied; non-keys are refused", () => {
  assert.equal(cleanKey("  sk-ant-api03-abcdefghijkl  "), "sk-ant-api03-abcdefghijkl");
  assert.equal(cleanKey('"sk-ant-api03-abcdefghijkl"'), "sk-ant-api03-abcdefghijkl");
  assert.equal(cleanKey("Bearer sk-or-v1-abcdefghijkl"), "sk-or-v1-abcdefghijkl");
  assert.equal(cleanKey(`OPENROUTER_API_KEY=${fake("sk-or-v1-", "")}`), fake("sk-or-v1-", ""));
  assert.throws(() => cleanKey(""), /Paste the API key/);
  assert.throws(() => cleanKey("sk-ant abc def ghi jkl"), /spaces/);
  assert.throws(() => cleanKey("short"), /doesn't look/);
});

test("a key for the wrong provider gets a warning, not a refusal", () => {
  assert.equal(keyWarning("anthropic", "sk-ant-api03-x"), "");
  assert.match(keyWarning("google", "sk-or-v1-abc"), /OpenRouter/);
  assert.match(keyWarning("openrouter", "xyz123456789"), /sk-or-/);
  assert.equal(keyWarning("openai", "anything-goes-here"), "", "custom endpoints have no shape");
});

test("endpoints are https, without credentials or /chat/completions", () => {
  assert.equal(cleanBase("https://api.groq.com/openai/v1/"), "https://api.groq.com/openai/v1");
  assert.equal(cleanBase("https://api.openai.com/v1/chat/completions?x=1"), "https://api.openai.com/v1");
  assert.throws(() => cleanBase("http://localhost:1234/v1"), /https/);
  assert.throws(() => cleanBase("https://me:pw@api.example.com/v1"), /key field/);
  assert.throws(() => cleanBase("not a url"), /URL/);
  assert.equal(cleanModelId(" openai/gpt-5.1 "), "openai/gpt-5.1");
  assert.throws(() => cleanModelId("gpt 5"), /spaces/);
});

test("model refs: Claude ids as before, provider:model for the others", () => {
  assert.deepEqual(parseRef("claude-haiku-5-5"), { provider: "anthropic", conn: "anthropic", model: "claude-haiku-5-5" });
  assert.deepEqual(parseRef("google:gemini-3.8-flash"), { provider: "google", conn: "google", model: "gemini-3.8-flash" });
  assert.deepEqual(parseRef("openrouter:x-ai/grok-4"), { provider: "openrouter", conn: "openrouter", model: "x-ai/grok-4" });
  assert.deepEqual(parseRef("openai-3:llama-5"), { provider: "openai", conn: "openai-3", model: "llama-5" });
  assert.deepEqual(parseRef("worker"), { special: "worker" });
  assert.equal(parseRef("openai-9:llama-5"), null, "five endpoints at most");
  assert.deepEqual(parseRef("rules"), { special: "rules" });
  assert.equal(parseRef("google:not-a-gemini"), null, "Google only takes its listed models");
  assert.equal(parseRef("claude-unknown"), null);
  assert.equal(parseRef("mystery:model"), null);
  assert.equal(cleanRef("agent"), "agent");
  assert.equal(cleanRef(42), null);
});

test("provider selection: a job runs only on a connected provider", () => {
  assert.deepEqual(resolveModel("rules", none), { kind: "rules" });
  assert.deepEqual(resolveModel("agent", none), { kind: "agent" });
  const miss = resolveModel("google:gemini-3.8-flash", none);
  assert.equal(miss.kind, "missing");
  assert.match((miss as { reason: string }).reason, /Google Gemini isn't connected/);
  assert.deepEqual(resolveModel("worker", none), { kind: "worker" });

  const google = resolveModel("google:gemini-3.8-flash", [state("google")]);
  assert.equal(google.kind, "call");
  assert.deepEqual(google.kind === "call" && [google.provider, google.model, google.label, google.price], ["google", "gemini-3.8-flash", "Gemini 3.8 Flash", { inPerM: 0.75, outPerM: 3.75 }]);

  // OpenRouter with no model in the ref uses the one chosen on its page, with the looked-up price.
  const or = resolveModel("openrouter:", [state("openrouter", { model: "x-ai/grok-4", price: { inPerM: 3, outPerM: 15 } })]);
  assert.equal(or.kind === "call" && or.model, "x-ai/grok-4");
  assert.deepEqual(or.kind === "call" && or.price, { inPerM: 3, outPerM: 15 });
  assert.equal(resolveModel("openrouter:", [state("openrouter")]).kind, "missing", "no model chosen yet");
  // A different model than the one priced has no known price.
  const other = resolveModel("openrouter:meta/llama-5", [state("openrouter", { model: "x-ai/grok-4", price: { inPerM: 3, outPerM: 15 } })]);
  assert.equal(other.kind === "call" && other.price, null);

  // Claude from the env key works like a saved one.
  assert.equal(resolveModel("claude-sonnet-5-5", [state("anthropic", { source: "env" })]).kind, "call");
  assert.equal(resolveModel("nonsense", none).kind, "missing");
});

test("the model menu lists Claude always, connected providers, rules and the agent", () => {
  const base = modelChoices(none).map((m) => m.id);
  assert.deepEqual(base, ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "rules", "worker", "agent"]);
  const all = modelChoices([state("google"), state("openrouter", { model: "x-ai/grok-4", price: { inPerM: 3, outPerM: 15 } }), state("openai", { model: "llama-5" })]);
  const ids = all.map((m) => m.id);
  assert.ok(ids.includes("google:gemini-4-argon") && ids.includes("openrouter:x-ai/grok-4") && ids.includes("openai:llama-5"));
  assert.equal(ids.at(-1), "agent");
  assert.equal(all.find((m) => m.id === "openai:llama-5")!.priced, false);
  // Costs follow the menu's prices.
  assert.equal(costUsd("openrouter:x-ai/grok-4", 1_000_000, 1_000_000, all), 18);
  assert.equal(costUsd("google:gemini-3.8-flash", 1_000_000, 0), 0.75, "a preset is priced even off the menu");
  assert.ok(estimate("google:gemini-3.5-flash-lite", 3, 1, all).perMonth < estimate("claude-sonnet-5-5", 3, 1, all).perMonth);
  assert.equal(modelInfo("openai:llama-5").priced, false);
  assert.equal(modelInfo("weird").id, "claude-opus-5-5", "unknown reads as the first model, as before");
});

test("the profile: automatic is Claude Sonnet with an Anthropic key, else the Mac", () => {
  assert.deepEqual(resolveProfile("auto", none), { kind: "agent" });
  const r = resolveProfile("auto", [state("anthropic", { source: "env" })]);
  assert.equal(r.kind === "call" && r.model, "claude-sonnet-5-5");
  assert.equal(resolveProfile("google:gemini-4-argon", [state("google")]).kind, "call");
  assert.equal(resolveProfile("google:gemini-4-argon", none).kind, "missing");
  assert.equal(cleanProfileChoice("auto"), "auto");
  assert.equal(cleanProfileChoice("rules"), null, "the profile has no rules version");
  assert.equal(cleanProfileChoice("agent"), "agent");
  assert.equal(callCost({ inPerM: 2, outPerM: 10 }, 35_000, 4_000), 0.11);
});

test("requests carry no key; the key header is per provider", () => {
  const ask = { system: "S", user: "U", schema: { type: "object" } };
  const g = chatRequest("google", "gemini-3.8-flash", ask);
  assert.equal(g.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.deepEqual((g.body as { generationConfig: { responseJsonSchema: unknown } }).generationConfig.responseJsonSchema, { type: "object" });
  const o = chatRequest("openrouter", "x-ai/grok-4", ask);
  assert.equal(o.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal((o.body as { model: string }).model, "x-ai/grok-4");
  assert.equal(chatRequest("openai", "llama-5", ask, "https://api.groq.com/openai/v1").url, "https://api.groq.com/openai/v1/chat/completions");
  for (const c of [g, o, checkRequest("anthropic"), checkRequest("openrouter")]) assert.ok(!JSON.stringify(c.headers).match(/key|authorization/i), "no key in the shapes");
  assert.deepEqual(keyHeaders("google", "AIzaX"), { "x-goog-api-key": "AIzaX" });
  assert.deepEqual(keyHeaders("anthropic", "sk-ant-X"), { "x-api-key": "sk-ant-X" });
  assert.deepEqual(keyHeaders("openrouter", "sk-or-X"), { authorization: "Bearer sk-or-X" });
});

test("answers: Gemini counts thinking as output; OpenRouter's own cost wins", () => {
  const g = readAnswer("google", {
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: "thinking", thought: true }, { text: '{"a":1}' }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
  });
  assert.deepEqual(g, { text: '{"a":1}', input: 100, output: 50, cost: null });
  assert.throws(() => readAnswer("google", { candidates: [{ finishReason: "MAX_TOKENS" }] }), /cut off/);
  assert.throws(() => readAnswer("google", { promptFeedback: { blockReason: "SAFETY" } }), /SAFETY/);
  const o = readAnswer("openrouter", { choices: [{ finish_reason: "stop", message: { content: "```json\n{\"b\":2}\n```" } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0012 } });
  assert.equal(o.cost, 0.0012);
  assert.deepEqual(parseJsonText(o.text), { b: 2 });
  assert.throws(() => readAnswer("openai", { choices: [{ finish_reason: "length", message: {} }] }), /cut off/);
  assert.throws(() => parseJsonText("not json"), /valid JSON/);
});

test("OpenRouter: spend from /key, price per million from /models", () => {
  assert.equal(openrouterCredit({ data: { usage: 1.2, limit: 10 } }), "$1.20 used of $10");
  assert.equal(openrouterCredit({ data: { usage: 12.5, limit: null } }), "$13 used");
  assert.equal(openrouterCredit({}), "");
  const list = { data: [{ id: "x-ai/grok-4", pricing: { prompt: "0.000003", completion: "0.000015" } }] };
  assert.deepEqual(openrouterPrice(list, "x-ai/grok-4"), { inPerM: 3, outPerM: 15 });
  assert.equal(openrouterPrice(list, "missing/model"), null);
});

test("provider errors are short and never echo a key", () => {
  const e = providerError(401, JSON.stringify({ error: { message: "Invalid API key sk-or-v1-abcdef0123456789 provided" } }));
  assert.match(e, /^the key was refused/);
  assert.ok(!e.includes("abcdef0123456789"));
  assert.ok(!providerError(400, JSON.stringify({ error: { message: "API key AIzaSyDUMMYDUMMYDUMMY not valid" } })).includes("AIzaSyD"));
  assert.equal(providerError(404, "<html>"), "not found (check the model or URL)");
  assert.match(providerError(400, JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } })), /^the key was refused/, "Gemini answers a bad key with 400");
});

test("the schema makes its tables", async () => {
  const db = new PGlite();
  await db.exec(AI_SCHEMA);
  await db.query("insert into ai_providers (owner_email, provider, key_enc, last4) values ('a', 'google', 'enc', 'abcd')");
  const r = await db.query<{ profile_model: string }>("insert into ai_settings (owner_email) values ('a') returning profile_model");
  assert.equal(r.rows[0].profile_model, "auto");
  await db.close();
});

test("several OpenAI-compatible endpoints, each by its own connection id and name", () => {
  assert.equal(kindOf("openai"), "openai");
  assert.equal(kindOf("openai-2"), "openai");
  assert.equal(kindOf("openai-6"), null);
  assert.equal(kindOf("ollama"), "ollama");
  assert.equal(kindOf("nope"), null);
  const states = [state("openai", { name: "OpenAI", model: "gpt-5.6-sol" }), state("openai-2", { name: "Groq", model: "llama-5" }), state("openai-3", { set: false })];
  const menu = modelChoices(states);
  const groq = menu.find((m) => m.id === "openai-2:llama-5")!;
  assert.equal(groq.label, "Groq · llama-5");
  assert.equal(groq.conn, "openai-2");
  assert.ok(menu.some((m) => m.id === "openai:gpt-5.6-sol" && m.label === "OpenAI · gpt-5.6-sol"));
  assert.ok(!menu.some((m) => m.conn === "openai-3"), "an endpoint without a key isn't on the menu");
  const r = resolveModel("openai-2:llama-5", states);
  assert.deepEqual(r.kind === "call" && [r.provider, r.conn, r.label], ["openai", "openai-2", "Groq · llama-5"]);
  assert.equal(nextEndpoint(states), "openai-3");
  assert.equal(nextEndpoint([1, 2, 3, 4, 5].map((n) => state(n === 1 ? "openai" : `openai-${n}`))), null);
});

test("Ollama: no key, this computer only, free", () => {
  assert.equal(cleanBase("http://localhost:11434/v1/chat/completions", "ollama"), "http://localhost:11434/v1");
  assert.equal(cleanBase("http://127.0.0.1:11434/v1", "ollama"), "http://127.0.0.1:11434/v1");
  assert.throws(() => cleanBase("http://10.0.0.5:11434/v1", "ollama"), /this computer/);
  assert.throws(() => cleanBase("https://ollama.example.com/v1", "ollama"), /this computer/);
  assert.throws(() => cleanBase("http://api.example.com/v1"), /https/, "other endpoints stay https");
  assert.deepEqual(keyHeaders("ollama", ""), {});
  const r = resolveModel("ollama:llama3.3", [state("ollama", { model: "llama3.3", last4: "" })]);
  assert.deepEqual(r.kind === "call" && r.price, { inPerM: 0, outPerM: 0 });
  assert.equal(chatRequest("ollama", "llama3.3", { system: "S", user: "U", schema: {} }, "http://localhost:11434/v1").url, "http://localhost:11434/v1/chat/completions");
  assert.equal(modelChoices([state("ollama", { model: "llama3.3" })]).find((m) => m.id === "ollama:llama3.3")!.priced, true);
});

test("OpenRouter only routes to providers that keep nothing and honour the schema", () => {
  const o = chatRequest("openrouter", "x-ai/grok-4", { system: "S", user: "U", schema: {} }) as { body: { provider?: unknown } };
  assert.deepEqual(o.body.provider, { zdr: true, data_collection: "deny", require_parameters: true });
  assert.deepEqual(OPENROUTER_ROUTING, o.body.provider);
  assert.equal((chatRequest("openai", "m", { system: "S", user: "U", schema: {} }, "https://x.example/v1") as { body: { provider?: unknown } }).body.provider, undefined);
});

test("Anthropic cost: cache writes 1.25x, reads 0.05x on Sonnet and Opus 5.5, 0.1x on Haiku", () => {
  const sonnet = { inPerM: 2, outPerM: 10 };
  const u = { input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 100_000 };
  assert.equal(anthropicCost("claude-sonnet-5-5", sonnet, u), 2 + 2.5 + 0.1 + 1);
  assert.equal(anthropicCost("claude-opus-5-5", { inPerM: 4, outPerM: 20 }, u), 4 + 5 + 0.2 + 2);
  assert.equal(Math.round(anthropicCost("claude-haiku-5-5", { inPerM: 0.1, outPerM: 0.5 }, u) * 1e6) / 1e6, 0.285);
  assert.equal(anthropicCost("claude-sonnet-5-5", null, u), 0);
});

test("Draft for me: automatic, or any connected model, never rules or an agent", () => {
  assert.equal(cleanDraftChoice(DRAFT_DEFAULT), "auto");
  assert.equal(cleanDraftChoice("openai:gpt-5.6-sol"), "openai:gpt-5.6-sol");
  assert.equal(cleanDraftChoice("claude-sonnet-5-5"), "claude-sonnet-5-5");
  for (const bad of ["rules", "agent", "worker", "mystery:x", 3]) assert.equal(cleanDraftChoice(bad), null);
});

test("an OpenAI key offers GPT-5.6 Sol and Luna in the menus with no model to type", () => {
  const env = state("openai", { source: "env", base: "https://api.openai.com/v1" });
  const menu = modelChoices([env]);
  const sol = menu.find((m) => m.id === "openai:gpt-5.6-sol")!;
  assert.equal(sol.label, "GPT-5.6 Sol");
  assert.equal(sol.priced, false);
  assert.ok(menu.some((m) => m.id === "openai:gpt-5.6-luna"));
  const r = resolveModel("openai:gpt-5.6-sol", [env]);
  assert.deepEqual(r.kind === "call" && [r.conn, r.model, r.label], ["openai", "gpt-5.6-sol", "GPT-5.6 Sol"]);
  assert.equal(cleanDraftChoice("openai:gpt-5.6-sol"), "openai:gpt-5.6-sol");
  // Chosen on the page as well: listed once.
  assert.equal(modelChoices([{ ...env, model: "gpt-5.6-sol" }]).filter((m) => m.id === "openai:gpt-5.6-sol").length, 1);
  // Another OpenAI-compatible endpoint (Groq) doesn't get OpenAI's models.
  assert.ok(!modelChoices([state("openai-2", { base: "https://api.groq.com/openai/v1" })]).some((m) => m.label.startsWith("GPT-5.6")));
});

test("OpenAI's own API gets max_completion_tokens and a reasoning effort; other endpoints max_tokens", () => {
  const ask = { system: "S", user: "U", schema: {}, maxTokens: 4000 };
  const body = (c: { body?: unknown }) => c.body as Record<string, unknown>;
  const oa = body(chatRequest("openai", "gpt-5.6-sol", ask, "https://api.openai.com/v1"));
  assert.equal(oa.max_tokens, undefined, "GPT-5.6 refuses max_tokens");
  assert.equal(oa.max_completion_tokens, 16000);
  assert.equal(oa.reasoning_effort, "low");
  assert.equal(body(chatRequest("openai", "gpt-5.6-sol", { ...ask, effort: "medium" }, "https://api.openai.com/v1")).reasoning_effort, "medium");
  const groq = body(chatRequest("openai", "llama-5", ask, "https://api.groq.com/openai/v1"));
  assert.equal(groq.max_tokens, 4000);
  assert.equal(groq.max_completion_tokens, undefined);
  assert.equal(body(chatRequest("openrouter", "x-ai/grok-4", ask)).max_tokens, 4000);
});

test("Vertex AI: Gemini's request at the region's address; env keys hidden where they aren't the owner's", async () => {
  const { vertexRequest, chatRequest, withoutEnvKey, modelLabel } = await import("../lib/ai.ts");
  const ask = { system: "s", user: "u", schema: { type: "object" } };
  const v = vertexRequest("gemini-4-argon", ask, { project: "angel-mail-prod", region: "us-central1" });
  assert.equal(v.url, "https://us-central1-aiplatform.googleapis.com/v1/projects/angel-mail-prod/locations/us-central1/publishers/google/models/gemini-4-argon:generateContent");
  assert.deepEqual(v.body, chatRequest("google", "gemini-4-argon", ask).body);
  assert.throws(() => vertexRequest("m", ask, { project: "x/../y", region: "us-central1" }), /isn't valid/);
  assert.throws(() => vertexRequest("m", ask, { project: "angel-mail-prod", region: "evil.example/" }), /isn't valid/);
  const env = { id: "anthropic", kind: "anthropic" as const, name: "Anthropic", set: true, source: "env" as const, last4: "1234", base: "", model: "", price: null, info: "", checkedAt: null, checkError: null };
  assert.deepEqual([withoutEnvKey(env).set, withoutEnvKey(env).source], [false, null]);
  const saved = { ...env, source: "saved" as const };
  assert.equal(withoutEnvKey(saved), saved);
  assert.equal(modelLabel("vertex:gemini-4-argon"), "Gemini 4 Argon");
  assert.equal(modelLabel("openai:gpt-5.6-sol"), "GPT-5.6 Sol");
  assert.equal(modelLabel("fireworks:deepseek-v4.1-flash"), "deepseek-v4.1-flash");
});
