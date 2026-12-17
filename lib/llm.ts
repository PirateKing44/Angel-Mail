import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { assertEndpoint, providerSecret } from "./aikeys.ts";
import type { Turn, TurnAnswer } from "./agentloop.ts";
import { EMBED_PROVIDERS, anthropicCost, callCost, chatRequest, embedRequest, keyHeaders, parseJsonText, parseRef, providerError, readAnswer, readEmbeddings, vertexRequest, type Ask, type Resolved, type Via } from "./ai.ts";

// One structured-output call to whichever provider a job resolved to (lib/ai.ts resolveModel):
// Claude through its SDK, Gemini and the OpenAI-shaped endpoints (OpenRouter, custom, Ollama) over fetch.
// Returns the parsed JSON, the tokens and the cost (OpenRouter's own figure when it sends one).
// `via`: keys the call brings instead of the owner's connection (the cloud gateway's own, M4.3); with
// `via.vertex` a Gemini model goes to Vertex AI with an access token rather than the Gemini API.
export async function askModel(owner: string, r: Extract<Resolved, { kind: "call" }>, ask: Ask, via?: Via): Promise<{ json: unknown; input: number; output: number; costUsd: number }> {
  const s = via ? { key: via.key, base: via.base || "", model: "" } : await providerSecret(owner, r.conn);
  if (!s) throw new Error("No API key for this provider; add it in Settings → AI connections");
  if (r.provider === "anthropic") {
    // Opus and Sonnet fall back to another model server-side if a safety classifier declines.
    const fallback = r.model === "claude-opus-5-5" || r.model === "claude-sonnet-5-5";
    const res = await new Anthropic({ apiKey: s.key }).beta.messages.create({
      model: r.model,
      max_tokens: ask.maxTokens || 16000,
      ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: { effort: ask.effort || "low", format: { type: "json_schema", schema: ask.schema } },
      system: [{ type: "text", text: ask.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: ask.user }],
    });
    if (res.stop_reason === "refusal") throw new Error("The model declined this");
    if (res.stop_reason === "max_tokens") throw new Error("The model's answer was cut off");
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const u = res.usage;
    const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    return { json: JSON.parse(text), input, output: u.output_tokens || 0, costUsd: anthropicCost(r.model, r.price, u) };
  }
  const vertex = r.provider === "google" ? via?.vertex : undefined;
  const c = vertex ? vertexRequest(r.model, ask, vertex) : chatRequest(r.provider, r.model, ask, s.base);
  if (r.provider === "openai" || r.provider === "ollama") await assertEndpoint(r.provider, new URL(c.url));
  const res = await fetch(c.url, {
    method: "POST",
    headers: { ...c.headers, ...(vertex ? { authorization: `Bearer ${s.key}` } : keyHeaders(r.provider, s.key)) },
    body: JSON.stringify(c.body),
    redirect: "error",
    signal: AbortSignal.timeout(110_000),
  });
  const body = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${r.label}: ${providerError(res.status, body)}`), { status: res.status });
  const a = readAnswer(r.provider, JSON.parse(body));
  return { json: parseJsonText(a.text), input: a.input, output: a.output, costUsd: a.cost ?? callCost(r.price, a.input, a.output) };
}

// One turn of a tool-using agent (lib/agentloop.ts runLoop; the triage agent, roadmap M2.7): one
// Messages API call with the loop's tools and the history so far, nothing else. This is the only
// place the agent loop reaches a model; the loop runs the tools itself, so no SDK helper makes calls
// of its own. Claude only for now (its tool use, effort and server-side fallback). The system prompt
// and the growing history are cached (prefix caching; tools render first, so they share it).
export async function askTurn(owner: string, r: Extract<Resolved, { kind: "call" }>, t: Turn): Promise<TurnAnswer> {
  if (r.provider !== "anthropic") throw new Error("The tool-using agent runs on Claude for now");
  const s = await providerSecret(owner, r.conn);
  if (!s) throw new Error("No API key for this provider; add it in Settings → AI connections");
  const fallback = r.model === "claude-opus-5-5" || r.model === "claude-sonnet-5-5";
  // One retry inside the SDK for a 429 / 5xx; the loop's own deadline caps the wait.
  const res = await new Anthropic({ apiKey: s.key, timeout: t.timeoutMs, maxRetries: 1 }).beta.messages.create({
    model: r.model,
    max_tokens: t.maxTokens || 16000,
    ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    output_config: { effort: t.effort || "low" },
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: t.system, cache_control: { type: "ephemeral" } }],
    tools: t.tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.input_schema as { type: "object" }, ...(x.strict ? { strict: true } : {}) })),
    messages: t.messages,
  });
  if (res.stop_reason === "refusal") throw new Error("The model declined this");
  const u = res.usage;
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return { content: res.content, stop: res.stop_reason, input, output: u.output_tokens || 0, costUsd: anthropicCost(r.model, r.price, u) };
}

// Embeddings on one of the owner's connections (lib/similar.ts): `ref` is a model ref such as
// "openai:text-embedding-3-small" (angel.config.ts ai.embeddings). The same rules as askModel:
// the owner's own key, no redirects, a custom endpoint public https, Ollama on this computer only.
export async function embed(owner: string, ref: string, texts: string[], dims = 0): Promise<{ vectors: number[][]; input: number }> {
  const r = parseRef(ref);
  if (!r || "special" in r || !EMBED_PROVIDERS.includes(r.provider)) throw new Error(`${ref} isn't an embedding model on an OpenAI-compatible, Gemini or Ollama connection`);
  if (!texts.length) return { vectors: [], input: 0 };
  const s = await providerSecret(owner, r.conn);
  if (!s) throw new Error("No connection for the embedding model; add it in Settings → AI connections");
  const c = embedRequest(r.provider, r.model, texts, s.base, dims);
  if (r.provider === "openai" || r.provider === "ollama") await assertEndpoint(r.provider, new URL(c.url));
  const res = await fetch(c.url, {
    method: "POST",
    headers: { ...c.headers, ...keyHeaders(r.provider, s.key) },
    body: JSON.stringify(c.body),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Embeddings: ${providerError(res.status, body)}`);
  return readEmbeddings(r.provider, JSON.parse(body), texts.length);
}
