import "server-only";
import { HttpError } from "./auth.ts";
import { q } from "./db.ts";
import { decryptToken, encryptToken } from "./auth.ts";
import { assertPublic } from "./safefetch.ts";
import { audit, ownerActor } from "./auditlog.ts";
import { log } from "./log.ts";
import { DROP_SETTING_SQL, MERGE_SETTING_SQL, TROUBLE, keyTrouble } from "./keytrouble.ts";
import {
  OPENROUTER_BASE,
  PROFILE_DEFAULT,
  PROVIDERS,
  checkRequest,
  cleanBase,
  cleanKey,
  cleanModelId,
  cleanName,
  cleanDraftChoice,
  cleanProfileChoice,
  cleanVoiceChoice,
  envKeyFits,
  voiceFromRow,
  voiceToRow,
  DRAFT_DEFAULT,
  keyHeaders,
  keyLast4,
  kindOf,
  isLoopback,
  openrouterCredit,
  openrouterPrice,
  provider,
  providerError,
  type ProviderId,
  type ProviderState,
} from "./ai.ts";

// API keys the owner pastes in Settings → AI connections, one row per connection in ai_providers (a
// provider's id, or "openai-2" … for more OpenAI-compatible endpoints). The key is stored encrypted
// like the Google refresh tokens (A256GCM keyed from SESSION_SECRET) and only decrypted here, right
// before a call; the client and the logs only ever get `last4`. A provider's env key
// (ANTHROPIC_API_KEY, OPENAI_API_KEY) counts as its first connection's key; a row may then hold only
// the model and endpoint (key_enc ''). Ollama needs no key.

type Row = {
  provider: string;
  name: string;
  key_enc: string;
  last4: string;
  base_url: string;
  model: string;
  in_per_m: number | null;
  out_per_m: number | null;
  info: string;
  checked_at: string | Date | null;
  check_error: string | null;
};

// The env key for a connection: only the provider's first connection ("openai", not "openai-2"), and
// only to the provider's own address. An owner who points the connection somewhere else brings their
// own key, so the operator's key is never sent to an endpoint someone typed in (SEC.2).
const envKey = (conn: string, base?: string | null) => {
  const p = provider(conn);
  if (!p?.envKey || conn !== p.id || !envKeyFits(base, p.defaultBase)) return "";
  return (process.env[p.envKey] || "").trim();
};

// Every connection: one per provider, plus the extra OpenAI-compatible endpoints that are saved.
export async function providerStates(owner: string): Promise<ProviderState[]> {
  const rows = await q<Row>("select provider, name, key_enc, last4, base_url, model, in_per_m, out_per_m, info, checked_at, check_error from ai_providers where owner_email = $1", [owner]);
  const ids = [...PROVIDERS.map((p) => p.id as string), ...rows.map((r) => r.provider).filter((id) => kindOf(id) === "openai" && id !== "openai").sort()];
  return ids.map((id) => {
    const p = provider(id)!;
    const r = rows.find((x) => x.provider === id);
    const env = envKey(id, r?.base_url);
    const own = !!r?.key_enc;
    return {
      id,
      kind: p.id,
      name: r?.name || p.name,
      set: own || !!env || (!!r && !p.needsKey),
      source: own || (r && !p.needsKey) ? "saved" : env ? "env" : null,
      last4: own ? r!.last4 : keyLast4(env),
      base: r?.base_url || (env ? p.defaultBase : ""),
      model: r?.model || "",
      price: r && r.in_per_m != null && r.out_per_m != null ? { inPerM: Number(r.in_per_m), outPerM: Number(r.out_per_m) } : null,
      info: r?.info || "",
      checkedAt: r?.checked_at ? new Date(r.checked_at).getTime() : null,
      checkError: r?.check_error || null,
    } satisfies ProviderState;
  });
}

// How a call on the owner's own key went (M4.11): a key that was refused or is out of credit is remembered
// until it works again or is replaced. Never in the way of the call itself.
export async function noteKey(owner: string, conn: string, error: unknown): Promise<void> {
  try {
    const why = error ? keyTrouble(error) : null;
    if (!error) return void (await q(DROP_SETTING_SQL, [owner, TROUBLE, conn]));
    if (!why) return;
    const last4 = (await providerStates(owner)).find((s) => s.id === conn)?.last4 ?? "";
    await q(MERGE_SETTING_SQL, [owner, TROUBLE, JSON.stringify({ [conn]: { why, last4 } })]);
    log.info("own key failed", { provider: conn, why });
  } catch (e) {
    log.warn("note key", { provider: conn, error: e instanceof Error ? e.message.slice(0, 160) : String(e) });
  }
}

// The key and settings for a call: a saved key first, then the env one.
export async function providerSecret(owner: string, conn: string): Promise<{ key: string; base: string; model: string } | null> {
  const p = provider(conn);
  if (!p) return null;
  const r = (await q<Row>("select key_enc, base_url, model from ai_providers where owner_email = $1 and provider = $2", [owner, conn]))[0];
  const key = r?.key_enc ? await decryptToken(r.key_enc) : envKey(conn, r?.base_url);
  if (!key && p.needsKey) return null;
  if (!r && !key) return null;
  return { key, base: r?.base_url || p.defaultBase, model: r?.model || "" };
}

// An endpoint's address may be called: public https, or this computer for Ollama.
export async function assertEndpoint(kind: ProviderId, url: URL): Promise<void> {
  if (kind === "ollama") {
    if (!isLoopback(url.hostname)) throw new Error("Ollama has to run on this computer");
    return;
  }
  await assertPublic(url, "endpoint");
}

// { key?, base?, model?, name? }: a new key replaces the old one; leaving it out keeps it (or the env
// key). Checks the connection right after (a failed check is shown, not a reason to refuse the save).
export async function saveProvider(owner: string, id: string, patch: { key?: unknown; base?: unknown; model?: unknown; name?: unknown }): Promise<void> {
  const p = provider(id);
  if (!p) throw new Error("Unknown provider");
  const cur = (await q<Row>("select * from ai_providers where owner_email = $1 and provider = $2", [owner, id]))[0];
  const hasKey = p.needsKey && patch.key !== undefined && String(patch.key).trim() !== "";
  const key = hasKey ? cleanKey(patch.key) : null;
  const base = p.needsBase ? (patch.base !== undefined ? cleanBase(patch.base, p.id) : cur?.base_url || p.defaultBase) : "";
  if (p.needsKey && !cur?.key_enc && !hasKey && !envKey(id, base)) throw new Error("Paste the API key");
  if (p.needsBase && !base) throw new Error("Enter the endpoint's URL");
  if (base) await assertEndpoint(p.id, new URL(base));
  const model = p.anyModel ? (patch.model !== undefined ? cleanModelId(patch.model) : cur?.model || "") : "";
  const name = p.id === "openai" ? (patch.name !== undefined ? cleanName(patch.name) : cur?.name || "") : "";
  const keyEnc = key ? await encryptToken(key) : cur?.key_enc || "";
  const last4 = key ? keyLast4(key) : cur?.last4 || "";
  const changed = !cur || !!key || base !== (cur?.base_url || "") || model !== (cur?.model || "");
  await q(
    `insert into ai_providers (owner_email, provider, key_enc, last4, base_url, model, name) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (owner_email, provider) do update set key_enc = $3, last4 = $4, base_url = $5, model = $6, name = $7, updated_at = now()`,
    [owner, id, keyEnc, last4, base, model, name],
  );
  // The audit log names the connection, never the key (lib/audit.ts).
  await audit({ owner, actor: ownerActor(), action: key ? "ai_key.add" : "settings.change", details: { provider: id, area: "ai" } });
  if (changed) await checkProvider(owner, id);
}

export async function removeProvider(owner: string, id: string): Promise<void> {
  const r = await q("delete from ai_providers where owner_email = $1 and provider = $2 returning 1", [owner, id]);
  if (r.length) await audit({ owner, actor: ownerActor(), action: "ai_key.remove", details: { provider: id } });
}

// One cheap authenticated read; OpenRouter also gives the key's spend and the chosen model's price.
export async function checkProvider(owner: string, id: string): Promise<{ error: string | null; info: string }> {
  const kind = kindOf(id);
  const s = await providerSecret(owner, id);
  if (!s || !kind) throw new Error("No key saved");
  let error: string | null = null;
  let info = "";
  let price: { inPerM: number; outPerM: number } | null = null;
  try {
    const c = checkRequest(kind, s.base);
    if (kind === "openai" || kind === "ollama") await assertEndpoint(kind, new URL(c.url));
    const r = await fetch(c.url, { headers: { ...c.headers, ...keyHeaders(kind, s.key) }, redirect: "error", signal: AbortSignal.timeout(12_000) });
    const body = await r.text();
    await noteKey(owner, id, r.ok ? null : { status: r.status, message: body.slice(0, 2000) });
    if (!r.ok) error = providerError(r.status, body);
    else if (kind === "openrouter") info = openrouterCredit(JSON.parse(body));
    // The model's price comes from OpenRouter's public list, whether or not the key works.
    if (kind === "openrouter" && s.model) {
      const list = await fetch(`${OPENROUTER_BASE}/models`, { signal: AbortSignal.timeout(12_000) }).then((x) => (x.ok ? x.json() : null));
      price = openrouterPrice(list, s.model);
      if (!price && list) error = error || `OpenRouter has no model called ${s.model}`;
    }
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 160) : "Check failed";
  }
  // An env key has no row; its check isn't stored.
  await q("update ai_providers set checked_at = now(), check_error = $3, info = $4, in_per_m = $5, out_per_m = $6 where owner_email = $1 and provider = $2", [
    owner,
    id,
    error,
    info,
    price?.inPerM ?? null,
    price?.outPerM ?? null,
  ]);
  return { error, info };
}

export async function profileChoice(owner: string): Promise<string> {
  const r = await q<{ profile_model: string }>("select profile_model from ai_settings where owner_email = $1", [owner]);
  return cleanProfileChoice(r[0]?.profile_model) || PROFILE_DEFAULT;
}

export async function saveProfileChoice(owner: string, choice: unknown): Promise<void> {
  const c = cleanProfileChoice(choice);
  if (!c) throw new HttpError(400, "Unknown model");
  await q("insert into ai_settings (owner_email, profile_model) values ($1, $2) on conflict (owner_email) do update set profile_model = $2", [owner, c]);
  await audit({ owner, actor: ownerActor(), action: "settings.change", details: { area: "ai", kind: "profile_model" } });
}

// What writes Draft for me from the iPhone and browsers ("auto" or a model ref; lib/ai.ts DRAFT_DEFAULT).
export async function draftChoice(owner: string): Promise<string> {
  const r = await q<{ draft_model: string }>("select draft_model from ai_settings where owner_email = $1", [owner]);
  return cleanDraftChoice(r[0]?.draft_model) || DRAFT_DEFAULT;
}

export async function saveDraftChoice(owner: string, choice: unknown): Promise<void> {
  const c = cleanDraftChoice(choice);
  if (!c) throw new HttpError(400, "Unknown model");
  await q("insert into ai_settings (owner_email, draft_model) values ($1, $2) on conflict (owner_email) do update set draft_model = $2", [owner, c]);
  await audit({ owner, actor: ownerActor(), action: "settings.change", details: { area: "ai", kind: "draft_model" } });
}

// What builds the voice profile per kind of contact ("auto", "off" or a model ref; lib/ai.ts VOICE_DEFAULT).
export async function voiceChoice(owner: string): Promise<string> {
  const r = await q<{ voice_model: string }>("select voice_model from ai_settings where owner_email = $1", [owner]);
  return voiceFromRow(r[0]?.voice_model);
}

export async function saveVoiceChoice(owner: string, choice: unknown): Promise<void> {
  const c = cleanVoiceChoice(choice);
  if (!c) throw new HttpError(400, "Unknown model");
  await q("insert into ai_settings (owner_email, voice_model) values ($1, $2) on conflict (owner_email) do update set voice_model = $2", [owner, voiceToRow(c)]);
  await audit({ owner, actor: ownerActor(), action: "settings.change", details: { area: "ai", kind: "voice_model" } });
}

// What each owner chose (the scheduled task's list; one without a row is on VOICE_DEFAULT).
export async function voiceChoices(): Promise<Map<string, string>> {
  const r = await q<{ owner_email: string; voice_model: string }>("select owner_email, voice_model from ai_settings");
  return new Map(r.map((x) => [x.owner_email, voiceFromRow(x.voice_model)]));
}
