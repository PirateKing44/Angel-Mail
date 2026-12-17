// AI connections (Settings → AI connections): the model providers Sterling Mail itself calls for
// auto triage and the learning profile, and which one does each job. Pure and shared with the client:
// the providers and their models with prices, key masking, choosing what a job runs on, and the
// request and answer shapes per provider (lib/llm.ts sends them). Keys never reach the client: it sees
// whether one is set and its last 4 characters (lib/aikeys.ts stores them encrypted).

// A provider is a kind of connection. Most have one connection each, named by the kind; OpenAI-compatible
// endpoints can have several ("openai", "openai-2" … "openai-5"), each with its own name, key and model.
export type ProviderId = "anthropic" | "google" | "openrouter" | "openai" | "ollama";
import { APP_NAME } from "./brand.ts";
export type ModelPreset = { id: string; label: string; note: string; inPerM: number; outPerM: number };
export type Provider = {
  id: ProviderId;
  name: string;
  short: string; // in model labels: "Gemini · 3.8 Flash"
  about: string;
  keyUrl: string;
  keyHint: string; // placeholder for the key field
  keyPrefix: string; // what its keys usually start with, for a gentle warning only
  presets: ModelPreset[];
  anyModel: boolean; // the model is typed (OpenRouter, a custom endpoint), not picked from presets
  needsBase: boolean;
  needsKey: boolean; // Ollama on this computer has none
  defaultBase: string;
  envKey: string; // the env variable that counts as this provider's key, if any
};

// List prices per million tokens, October 2026 (Anthropic and ai.google.dev/gemini-api/docs/pricing).
// Gemini's prices double on Dec 1 2026 (4 Argon) and Jan 1 2027 (3.8 Flash); update them then.
export const PROVIDERS: Provider[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    short: "Claude",
    about: "Claude, by Anthropic. The default for auto triage and your profile.",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyHint: "sk-ant-…",
    keyPrefix: "sk-ant-",
    presets: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Best judgment and replies", inPerM: 4, outPerM: 20 },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Half Opus's price", inPerM: 2, outPerM: 10 },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Cheapest; simpler replies", inPerM: 0.1, outPerM: 0.5 },
    ],
    anyModel: false,
    needsBase: false,
    needsKey: true,
    defaultBase: "",
    envKey: "ANTHROPIC_API_KEY",
  },
  {
    id: "google",
    name: "Google Gemini",
    short: "Gemini",
    about: "Gemini models through the Gemini API (Google AI Studio key).",
    keyUrl: "https://aistudio.google.com/apikey",
    keyHint: "AIza…",
    keyPrefix: "AIza",
    presets: [
      { id: "gemini-4-argon", label: "Gemini 4 Argon", note: "Google's best; price doubles Dec 1", inPerM: 2, outPerM: 10 },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "Fast and cheap", inPerM: 0.75, outPerM: 3.75 },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", note: "Cheapest Gemini", inPerM: 0.3, outPerM: 2.5 },
    ],
    anyModel: false,
    needsBase: false,
    needsKey: true,
    defaultBase: "",
    envKey: "",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    short: "OpenRouter",
    about: "One key for hundreds of models (GPT, Grok, Llama, DeepSeek…). OpenRouter reports each call's cost. Calls only go to its providers that keep no data and don't train on it.",
    keyUrl: "https://openrouter.ai/settings/keys",
    keyHint: "sk-or-…",
    keyPrefix: "sk-or-",
    presets: [],
    anyModel: true,
    needsBase: false,
    needsKey: true,
    defaultBase: "",
    envKey: "",
  },
  {
    id: "openai",
    name: "OpenAI-compatible",
    short: "Custom",
    about: "OpenAI, Groq, Together, xAI or any endpoint that speaks the OpenAI chat API.",
    keyUrl: "https://platform.openai.com/api-keys",
    keyHint: "sk-…",
    keyPrefix: "",
    presets: [],
    anyModel: true,
    needsBase: true,
    needsKey: true,
    defaultBase: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
  },
  {
    id: "ollama",
    name: "Ollama",
    short: "Ollama",
    about: `Open models running on the same computer as this ${APP_NAME} server, with Ollama. Free, and the mail never leaves the machine. For a self-hosted server; a hosted one (Vercel) has no Ollama.`,
    keyUrl: "https://ollama.com/download",
    keyHint: "",
    keyPrefix: "",
    presets: [],
    anyModel: true,
    needsBase: true,
    needsKey: false,
    defaultBase: "http://localhost:11434/v1",
    envKey: "",
  },
];
// The kind a connection id belongs to: "openai-3" is an OpenAI-compatible endpoint. Null: unknown.
export const MAX_ENDPOINTS = 5;
export function kindOf(conn: string): ProviderId | null {
  const m = /^openai(?:-([2-9]))?$/.exec(conn);
  if (m) return !m[1] || Number(m[1]) <= MAX_ENDPOINTS ? "openai" : null;
  return PROVIDERS.some((p) => p.id === conn && p.id !== "openai") ? (conn as ProviderId) : null;
}
// A provider by its kind or by one of its connections' ids.
export const provider = (id: string) => PROVIDERS.find((p) => p.id === kindOf(id));
// The next free id for another OpenAI-compatible endpoint, or null when all five are in use.
export function nextEndpoint(states: { id: string; set: boolean }[]): string | null {
  for (let n = 1; n <= MAX_ENDPOINTS; n++) {
    const id = n === 1 ? "openai" : `openai-${n}`;
    if (!states.some((s) => s.id === id && s.set)) return id;
  }
  return null;
}

// What the client knows about one connection: never the key itself.
export type ProviderState = {
  id: string; // the connection: the provider's id, or "openai-2" … for more endpoints
  kind: ProviderId;
  name: string; // what the owner called an endpoint ("Groq"); the provider's name otherwise
  set: boolean;
  source: "saved" | "env" | null; // env: the provider's envKey (ANTHROPIC_API_KEY, OPENAI_API_KEY) in Vercel
  last4: string;
  base: string;
  model: string; // OpenRouter / custom endpoint: the model id to call
  price: { inPerM: number; outPerM: number } | null; // looked up for that model when known
  info: string; // e.g. OpenRouter's "$1.20 used of $10"
  checkedAt: number | null;
  checkError: string | null;
};

export const maskKey = (last4: string) => (last4 ? `••••${last4}` : "••••");
export const keyLast4 = (key: string) => (key.length >= 12 ? key.slice(-4) : "");

// A pasted key, tidied: whitespace, quotes, "Bearer " and "NAME=" around it are dropped. Throws a
// message for the settings page when it can't be a key.
export function cleanKey(raw: unknown): string {
  let k = String(raw ?? "").trim();
  k = k.replace(/^[A-Z][A-Z0-9_]*\s*=\s*/, "").replace(/^Bearer\s+/i, "").trim();
  k = k.replace(/^["'`]+|["'`]+$/g, "").trim();
  if (!k) throw new Error("Paste the API key");
  if (/\s/.test(k)) throw new Error("That key has spaces in it; paste just the key");
  if (k.length < 12 || k.length > 500) throw new Error("That doesn't look like an API key");
  return k;
}

// A gentle warning when a key doesn't look like the provider's own (it is saved anyway).
export function keyWarning(id: ProviderId, key: string): string {
  const p = provider(id);
  if (!p?.keyPrefix || key.startsWith(p.keyPrefix)) return "";
  const other = PROVIDERS.find((x) => x.keyPrefix && x.id !== id && key.startsWith(x.keyPrefix));
  return other ? `This looks like a key for ${other.name}.` : `${p.name} keys usually start with ${p.keyPrefix}.`;
}

// Ollama's address: only this computer (localhost, 127.0.0.1, ::1), so the setting can't point the
// server at anything else.
export const isLoopback = (host: string) => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host.toLowerCase());

// The base URL of an OpenAI-compatible endpoint: https only, no credentials, without a trailing
// /chat/completions (people paste the full URL). Ollama's is http or https on this computer only.
export function cleanBase(raw: unknown, kind: ProviderId = "openai"): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new Error("Enter the endpoint's URL, like https://api.openai.com/v1");
  }
  if (kind === "ollama") {
    if (!isLoopback(u.hostname)) throw new Error("Ollama has to run on this computer: http://localhost:11434/v1");
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Use http://localhost:11434/v1");
  } else if (u.protocol !== "https:") throw new Error("The endpoint has to be https");
  if (u.username || u.password) throw new Error("Put the key in the key field, not the URL");
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
}

// An endpoint's name, as the owner calls it ("Groq", "OpenAI"); the provider's name when left empty.
export const cleanName = (raw: unknown) => String(raw ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 40);

export function cleanModelId(raw: unknown): string {
  const m = String(raw ?? "").trim();
  if (!m) return "";
  if (!/^[\w.:/@+-]{1,120}$/.test(m)) throw new Error("A model id has no spaces, like openai/gpt-5.1");
  return m;
}

// What a job (an inbox's auto triage, the profile) runs on is a model ref: a Claude id as before
// ("claude-sonnet-5-5"), "rules", "agent", "worker" (the owner's always-on computer, lib/jobs.ts), or
// "connection:model" ("google:gemini-3.8-flash",
// "openrouter:x-ai/grok-5", "openrouter:" = the model chosen on the OpenRouter page).
export type ModelRef = string;
export function parseRef(ref: string): { provider: ProviderId; conn: string; model: string } | { special: "rules" | "agent" | "worker" } | null {
  if (ref === "rules" || ref === "agent" || ref === "worker") return { special: ref };
  if (provider("anthropic")!.presets.some((m) => m.id === ref)) return { provider: "anthropic", conn: "anthropic", model: ref };
  const i = ref.indexOf(":");
  if (i < 0) return null;
  const conn = ref.slice(0, i);
  const p = provider(conn);
  if (!p) return null;
  const model = ref.slice(i + 1);
  if (!p.anyModel && !p.presets.some((m) => m.id === model)) return null;
  if (model && !/^[\w.:/@+-]{1,120}$/.test(model)) return null;
  return { provider: p.id, conn, model };
}
export const refOf = (conn: string, model: string) => (conn === "anthropic" ? model : `${conn}:${model}`);
export const cleanRef = (ref: unknown): ModelRef | null => (typeof ref === "string" && parseRef(ref) ? ref : null);

// What a job will actually do with the providers as they are now.
export type Resolved =
  | { kind: "call"; provider: ProviderId; conn: string; model: string; label: string; price: { inPerM: number; outPerM: number } | null }
  | { kind: "rules" }
  | { kind: "agent" }
  | { kind: "worker" }
  | { kind: "missing"; provider: ProviderId | null; reason: string };

export function resolveModel(ref: string, states: ProviderState[]): Resolved {
  const r = parseRef(ref);
  if (!r) return { kind: "missing", provider: null, reason: `Unknown model "${ref}"; choose another` };
  if ("special" in r) return { kind: r.special };
  const p = provider(r.provider)!;
  const s = states.find((x) => x.id === r.conn);
  const name = s?.name || p.name;
  if (!s?.set) return { kind: "missing", provider: p.id, reason: `${name} isn't connected: add it in Settings → AI connections, or choose another model` };
  const model = r.model || s.model;
  if (!model) return { kind: "missing", provider: p.id, reason: `Choose a model on the ${name} page in Settings → AI connections` };
  const preset = p.presets.find((m) => m.id === model);
  const known = OPENAI_MODELS.find((m) => m.id === model && isOpenAi(s));
  const price = preset ? { inPerM: preset.inPerM, outPerM: preset.outPerM } : p.id === "ollama" ? { inPerM: 0, outPerM: 0 } : model === s.model ? s.price : null;
  return { kind: "call", provider: p.id, conn: r.conn, model, label: preset?.label || known?.label || `${p.id === "openai" ? name : p.short} · ${model}`, price };
}

// A connection to OpenAI itself (its own address, or OPENAI_API_KEY) offers OpenAI's models in the
// menus straight away, with no model to type first. No per-token price is recorded for them yet
// (the bake-off ran them on a ChatGPT sign-in), so runs on them show as "price not known".
export const OPENAI_MODELS: { id: string; label: string; note: string }[] = [
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", note: "OpenAI; first with every judge in the drafting bake-off" },
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", note: "OpenAI; the cheap writer" },
];
export const isOpenAi = (s: Pick<ProviderState, "kind" | "base">) => s.kind === "openai" && /^https:\/\/api\.openai\.com\/v1\/?$/.test(s.base || "");

// The model menu for auto triage and the profile: Claude always (as before; it says when its key is
// missing), each connected provider's models, the free rules and the agent on the Mac. `ai` models
// cost money; prices are per million tokens (0 and "price not known" for an unpriced endpoint).
// `calls`: model calls a run usually makes, for the cost estimate (1 when not given).
export type ModelInfo = { id: ModelRef; label: string; note: string; inPerM: number; outPerM: number; ai: boolean; provider?: ProviderId; conn?: string; priced?: boolean; calls?: number };
export const RULES_INFO: ModelInfo = { id: "rules", label: "Built-in rules", note: "Free, no AI: newsletters and follow-ups only", inPerM: 0, outPerM: 0, ai: false };
export const AGENT_INFO: ModelInfo = {
  id: "agent",
  label: "Claude Code on your Mac (Max plan)",
  note: "No API cost: Claude Code (or Codex, Grok Bot) runs the pass over MCP on its own schedule, while the Mac is on",
  inPerM: 0,
  outPerM: 0,
  ai: false,
};
export const WORKER_INFO: ModelInfo = {
  id: "worker",
  label: "Claude Code on your worker",
  note: "No API cost: your always-on Mac runs the pass with Claude Code on your own plan (Settings → AI connections → Workers). It has to be online when the pass is due",
  inPerM: 0,
  outPerM: 0,
  ai: false,
};
const presetInfo = (p: Provider, m: ModelPreset): ModelInfo => ({ id: refOf(p.id, m.id), label: m.label, note: m.note, inPerM: m.inPerM, outPerM: m.outPerM, ai: true, provider: p.id, conn: p.id, priced: true });
export const CLAUDE_MODELS: ModelInfo[] = provider("anthropic")!.presets.map((m) => presetInfo(provider("anthropic")!, m));

export function modelChoices(states: ProviderState[]): ModelInfo[] {
  const out: ModelInfo[] = [...CLAUDE_MODELS];
  for (const s of states) {
    const p = provider(s.id);
    if (!p || p.id === "anthropic" || !s.set) continue;
    if (!p.anyModel) out.push(...p.presets.map((m) => presetInfo(p, m)));
    if (isOpenAi(s))
      out.push(...OPENAI_MODELS.map((m) => ({ id: refOf(s.id, m.id), label: m.label, note: `${m.note}; price not known, cost shows as $0`, inPerM: 0, outPerM: 0, ai: true, provider: p.id, conn: s.id, priced: false })));
    if (p.anyModel && s.model && !(isOpenAi(s) && OPENAI_MODELS.some((m) => m.id === s.model))) {
      const free = p.id === "ollama";
      out.push({
        id: refOf(s.id, s.model),
        label: `${p.id === "openai" ? s.name || p.short : p.short} · ${s.model}`,
        note: free ? "Ollama on this computer; free" : s.price ? s.name || p.name : `${s.name || p.name}; price not known, cost shows as $0`,
        inPerM: s.price?.inPerM || 0,
        outPerM: s.price?.outPerM || 0,
        ai: true,
        provider: p.id,
        conn: s.id,
        priced: free || !!s.price,
      });
    }
  }
  return [...out, RULES_INFO, WORKER_INFO, AGENT_INFO];
}

// The profile ("How you use email") is written once per inbox. "auto" keeps today's behaviour:
// Claude Sonnet when an Anthropic key is set, otherwise Claude Code on the Mac.
export const PROFILE_TOKENS = { input: 35_000, output: 4_000 };
export const PROFILE_DEFAULT = "auto";
export function resolveProfile(choice: string, states: ProviderState[]): Resolved {
  if (choice === "rules") return { kind: "agent" }; // the profile has no rules version
  if (choice !== PROFILE_DEFAULT) return resolveModel(choice, states);
  return states.find((s) => s.id === "anthropic")?.set ? resolveModel("claude-sonnet-5-5", states) : { kind: "agent" };
}
export const cleanProfileChoice = (v: unknown): string | null => (v === PROFILE_DEFAULT || (cleanRef(v) && v !== "rules") ? String(v) : null);

// Draft for me: "auto" goes by the router order (docs/ROADMAP.md 5.2): a worker that is online, then
// Claude Sonnet when an Anthropic key is set, then the demo or the Mac app. Any connected model can be
// chosen instead; it then writes every draft from the iPhone and browsers (the Mac app still uses
// Claude Code when you press Draft for me there).
export const DRAFT_DEFAULT = "auto";
export const DRAFT_TOKENS = { input: 9_000, output: 700 };
export const cleanDraftChoice = (v: unknown): string | null => {
  if (v === DRAFT_DEFAULT) return DRAFT_DEFAULT;
  const r = typeof v === "string" ? parseRef(v) : null;
  return r && !("special" in r) ? String(v) : null;
};

// The voice profile per kind of contact (M2.6): on by itself (UI.22, 2026-11-29), on Automatic (the
// router's own order: the owner's key, else the plan's models; with neither nothing is read). Only a
// model (the worker and agent engines come with M2.8).
export const VOICE_OFF = "off";
export const VOICE_DEFAULT = "auto";
// As `ai_settings.voice_model` holds it. Migration 6 gave every row "off" from when that was the default,
// so "off" there means nobody chose; switched off by the owner is VOICE_NONE.
const VOICE_NONE = "none";
export const voiceFromRow = (v: unknown): string => (v === VOICE_NONE ? VOICE_OFF : v === undefined || v === null || v === VOICE_OFF ? VOICE_DEFAULT : cleanVoiceChoice(v) || VOICE_DEFAULT);
export const voiceToRow = (choice: string): string => (choice === VOICE_OFF ? VOICE_NONE : choice);
export const cleanVoiceChoice = (v: unknown): string | null => {
  if (v === VOICE_OFF || v === VOICE_DEFAULT) return v;
  const r = typeof v === "string" ? parseRef(v) : null;
  return r && !("special" in r) ? String(v) : null;
};

export const callCost = (price: { inPerM: number; outPerM: number } | null, input: number, output: number) => (price ? (input * price.inPerM + output * price.outPerM) / 1_000_000 : 0);

// What an Anthropic call cost: cache writes at 1.25x the input price, cache reads at 0.05x for Sonnet
// and Opus 5.5 and 0.1x for the others (Anthropic's prices, October 2026).
export function anthropicCost(model: string, price: { inPerM: number; outPerM: number } | null, u: { input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; output_tokens?: number | null }): number {
  if (!price) return 0;
  const read = /^claude-(sonnet|opus)-5-5/.test(model) ? 0.05 : 0.1;
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * read;
  return (input * price.inPerM + (u.output_tokens || 0) * price.outPerM) / 1_000_000;
}

// ---- Requests and answers per provider (lib/llm.ts sends them; the key is added there) ----

export type Ask = { system: string; user: string; schema: Record<string, unknown>; maxTokens?: number; effort?: "low" | "medium" };
export type HttpCall = { url: string; headers: Record<string, string>; body?: unknown };

export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
// OpenRouter routes only to providers that keep nothing (zero data retention) and don't collect data,
// and that support every parameter sent (the JSON schema), instead of quietly dropping it.
export const OPENROUTER_ROUTING = { zdr: true, data_collection: "deny", require_parameters: true } as const;
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
// OpenRouter's app attribution: this deployment's own address (APP_URL, as sign-in uses) and name.
const appHeaders = () => ({ "HTTP-Referer": (globalThis.process?.env?.APP_URL || "http://localhost:3400").replace(/\/$/, ""), "X-Title": APP_NAME });

// Google and the OpenAI-shaped endpoints (Anthropic goes through its SDK). The key header is left out.
export function chatRequest(p: Exclude<ProviderId, "anthropic">, model: string, ask: Ask, base = ""): HttpCall {
  const max = ask.maxTokens || 16000;
  if (p === "google")
    return {
      url: `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { "content-type": "application/json" },
      body: {
        systemInstruction: { parts: [{ text: ask.system }] },
        contents: [{ role: "user", parts: [{ text: ask.user }] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: ask.schema, maxOutputTokens: max },
      },
    };
  return {
    url: `${p === "openrouter" ? OPENROUTER_BASE : base}/chat/completions`,
    headers: { "content-type": "application/json", ...(p === "openrouter" ? appHeaders() : {}) },
    body: {
      model,
      // OpenAI's own GPT-5 models take max_completion_tokens (which also counts their thinking, so it
      // gets room) and a reasoning effort; they refuse max_tokens. Other endpoints keep max_tokens.
      ...(p === "openai" && isOpenAi({ kind: p, base })
        ? { max_completion_tokens: Math.max(max, 16000), reasoning_effort: ask.effort || "low" }
        : { max_tokens: max }),
      messages: [
        { role: "system", content: ask.system },
        { role: "user", content: ask.user },
      ],
      response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: ask.schema } },
      ...(p === "openrouter" ? { provider: OPENROUTER_ROUTING } : {}),
    },
  };
}

// Gemini on Vertex AI (the cloud's only way to Gemini, N5: the Developer API keeps prompts): the same
// generateContent body as the Gemini API, at the region's own address, with an OAuth access token
// (lib/llm.ts adds it). The answer reads as Gemini's (readAnswer "google").
export type VertexTarget = { project: string; region: string };
export const VERTEX_REGION = /^[a-z]+-[a-z]+[0-9]{1,2}$/;
export const VERTEX_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export function vertexRequest(model: string, ask: Ask, v: VertexTarget): HttpCall {
  if (!VERTEX_REGION.test(v.region) || !VERTEX_PROJECT.test(v.project)) throw new Error("Vertex AI: the project or region isn't valid");
  const gemini = chatRequest("google", model, ask);
  return {
    url: `https://${v.region}-aiplatform.googleapis.com/v1/projects/${v.project}/locations/${v.region}/publishers/google/models/${encodeURIComponent(model)}:generateContent`,
    headers: gemini.headers,
    body: gemini.body,
  };
}

// Keys a call brings with it instead of the owner's saved connection: the cloud gateway's own
// (a hosted edition's, from env only). `key` is the API key, or Vertex's access token; `base`
// an OpenAI-compatible endpoint's address (OpenAI itself, Fireworks).
export type Via = { key: string; base?: string; vertex?: VertexTarget };

// A "host:model" ref as people read it: "Claude Sonnet 5.5", "GPT-5.6 Luna", "Gemini 4 Argon", else the model id.
export function modelLabel(ref: string): string {
  const i = ref.indexOf(":");
  const host = ref.slice(0, i);
  const model = ref.slice(i + 1);
  const pid = host === "vertex" ? "google" : host;
  const preset = PROVIDERS.find((p) => p.id === pid)?.presets.find((m) => m.id === model);
  return preset?.label || OPENAI_MODELS.find((m) => m.id === model)?.label || model || ref;
}

// A connection whose key is only the provider's env key, as if it weren't set: where env keys belong to
// the operator rather than the owner (the cloud, lib/router.ts Routing.envKeys).
export const withoutEnvKey = (s: ProviderState): ProviderState => (s.source === "env" ? { ...s, set: false, source: null, last4: "" } : s);

// The answer's text and usage; `cost` when the provider reports it (OpenRouter, in dollars).
export function readAnswer(p: Exclude<ProviderId, "anthropic">, res: unknown): { text: string; input: number; output: number; cost: number | null } {
  const r = (res || {}) as Record<string, any>;
  if (p === "google") {
    const c = r.candidates?.[0];
    if (!c) throw new Error(r.promptFeedback?.blockReason ? `Gemini declined this (${r.promptFeedback.blockReason})` : "Gemini sent no answer");
    if (c.finishReason === "MAX_TOKENS") throw new Error("The model's answer was cut off");
    if (c.finishReason && !["STOP", "FINISH_REASON_UNSPECIFIED"].includes(c.finishReason)) throw new Error(`Gemini stopped: ${c.finishReason}`);
    const text = (c.content?.parts || []).filter((x: { thought?: boolean }) => !x.thought).map((x: { text?: string }) => x.text || "").join("");
    const u = r.usageMetadata || {};
    return { text, input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), cost: null };
  }
  const c = r.choices?.[0];
  if (!c) throw new Error(r.error?.message || "The model sent no answer");
  if (c.finish_reason === "length") throw new Error("The model's answer was cut off");
  if (c.message?.refusal) throw new Error("The model declined this");
  const u = r.usage || {};
  return { text: String(c.message?.content || ""), input: u.prompt_tokens || 0, output: u.completion_tokens || 0, cost: typeof u.cost === "number" ? u.cost : null };
}

// Embeddings (M2.6, lib/similar.ts): the providers that offer them. OpenAI-compatible endpoints
// (OpenAI itself, and Ollama's /v1) take `/embeddings`; OpenAI's own models and Gemini are asked for
// `dims` dimensions. Anthropic and OpenRouter have none here. The key header is left out.
export const EMBED_PROVIDERS: ProviderId[] = ["openai", "google", "ollama"];
export function embedRequest(p: ProviderId, model: string, texts: string[], base = "", dims = 0): HttpCall {
  if (p === "google")
    return {
      url: `${GEMINI_BASE}/models/${encodeURIComponent(model)}:batchEmbedContents`,
      headers: { "content-type": "application/json" },
      body: { requests: texts.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] }, ...(dims ? { outputDimensionality: dims } : {}) })) },
    };
  if (p !== "openai" && p !== "ollama") throw new Error(`${provider(p)?.name || p} doesn't offer embeddings here; use an OpenAI-compatible, Gemini or Ollama connection`);
  return {
    url: `${base}/embeddings`,
    headers: { "content-type": "application/json" },
    body: { model, input: texts, ...(dims && p === "openai" && isOpenAi({ kind: p, base }) ? { dimensions: dims } : {}) },
  };
}
export function readEmbeddings(p: ProviderId, res: unknown, n: number): { vectors: number[][]; input: number } {
  const r = (res || {}) as Record<string, any>;
  const vectors: number[][] =
    p === "google" ? (r.embeddings || []).map((e: { values?: number[] }) => e.values || []) : [...(r.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d: { embedding?: number[] }) => d.embedding || []);
  if (vectors.length !== n || vectors.some((v) => !Array.isArray(v) || !v.length || v.some((x) => typeof x !== "number"))) throw new Error("The embedding answer didn't match what was asked");
  return { vectors, input: Number(r.usage?.prompt_tokens || r.usage?.total_tokens || 0) };
}

// JSON out of the text, also when an endpoint wraps it in a ``` fence.
export function parseJsonText(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    throw new Error("The model's answer wasn't valid JSON");
  }
}

// "Check" on a provider's page: a cheap authenticated read (the key header is added in lib/llm.ts).
export function checkRequest(p: ProviderId, base = ""): HttpCall {
  if (p === "anthropic") return { url: "https://api.anthropic.com/v1/models?limit=1", headers: { "anthropic-version": "2023-06-01" } };
  if (p === "google") return { url: `${GEMINI_BASE}/models?pageSize=1`, headers: {} };
  if (p === "openrouter") return { url: `${OPENROUTER_BASE}/key`, headers: {} };
  return { url: `${base}/models`, headers: {} };
}
export function keyHeaders(p: ProviderId, key: string): Record<string, string> {
  if (!key) return {};
  if (p === "anthropic") return { "x-api-key": key };
  if (p === "google") return { "x-goog-api-key": key };
  return { authorization: `Bearer ${key}` };
}

// OpenRouter's /key: what this key has spent, and its limit if it has one.
export function openrouterCredit(res: unknown): string {
  const d = ((res || {}) as { data?: { usage?: number; limit?: number | null } }).data;
  if (!d || typeof d.usage !== "number") return "";
  const money = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n)}`;
  return typeof d.limit === "number" ? `${money(d.usage)} used of ${money(d.limit)}` : `${money(d.usage)} used`;
}

// A model's price from OpenRouter's /models list (dollars per token, as strings) per million tokens.
export function openrouterPrice(res: unknown, model: string): { inPerM: number; outPerM: number } | null {
  const list = ((res || {}) as { data?: { id: string; pricing?: { prompt?: string; completion?: string } }[] }).data || [];
  const m = list.find((x) => x.id === model);
  const inp = Number(m?.pricing?.prompt);
  const out = Number(m?.pricing?.completion);
  if (!m || !Number.isFinite(inp) || !Number.isFinite(out) || inp < 0 || out < 0) return null;
  return { inPerM: Math.round(inp * 1e6 * 1e4) / 1e4, outPerM: Math.round(out * 1e6 * 1e4) / 1e4 };
}

// A provider's error, short and without echoing anything that could be a key.
export function providerError(status: number, body: string): string {
  let msg = "";
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message || j?.error?.type || j?.message || (typeof j?.error === "string" ? j.error : "");
  } catch {
    msg = "";
  }
  const why = status === 401 || status === 403 || (status === 400 && /api.?key/i.test(String(msg))) ? "the key was refused" : status === 404 ? "not found (check the model or URL)" : status === 429 ? "rate limited or out of credit" : `error ${status}`;
  const clean = String(msg).replace(/(sk-[\w-]{6,}|AIza[\w-]{6,}|[\w-]{32,})/g, "…").slice(0, 160);
  return clean ? `${why}: ${clean}` : why;
}

export const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(n < 0.1 ? 3 : 2)}`;
export const pricePerM = (p: { inPerM: number; outPerM: number } | null) => (p ? `${dollars(p.inPerM)} in / ${dollars(p.outPerM)} out per million tokens` : "price not known");

// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const AI_SCHEMA = `
create table if not exists ai_providers (
  owner_email text not null,
  provider text not null,
  key_enc text not null,
  last4 text not null default '',
  base_url text not null default '',
  model text not null default '',
  in_per_m double precision,
  out_per_m double precision,
  info text not null default '',
  checked_at timestamptz,
  check_error text,
  updated_at timestamptz not null default now(),
  primary key (owner_email, provider)
);
create table if not exists ai_settings (
  owner_email text primary key,
  profile_model text not null default 'auto'
);
alter table ai_providers add column if not exists name text not null default '';
alter table ai_settings add column if not exists draft_model text not null default 'auto';
`;

// May the operator's env key (OPENAI_API_KEY, …) go to this address? Only to the provider's own: an
// owner who points a connection elsewhere brings their own key (SEC.2, security audit C4).
export function envKeyFits(base: string | null | undefined, defaultBase: string): boolean {
  if (!base) return true;
  const norm = (v: string) => v.trim().replace(/\/+$/, "").toLowerCase();
  return !!defaultBase && norm(base) === norm(defaultBase);
}
