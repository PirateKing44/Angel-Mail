import { apiError, HttpError, isDemo, requireEmail } from "@/lib/auth.ts";
import { checkProvider, draftChoice, profileChoice, providerStates, removeProvider, saveDraftChoice, saveProfileChoice, saveProvider, saveVoiceChoice, voiceChoice } from "@/lib/aikeys.ts";
import { DRAFT_DEFAULT, DRAFT_TOKENS, PROFILE_DEFAULT, PROVIDERS, PROFILE_TOKENS, VOICE_DEFAULT, VOICE_OFF, kindOf, modelChoices, nextEndpoint, resolveModel, resolveProfile } from "@/lib/ai.ts";
import { triageSettings } from "@/lib/autorun.ts";
import { AUTO_TRIAGE_INFO, AUTO_TRIAGE_REF, modelInfo, resolveTriage } from "@/lib/autotriage.ts";
import { houseCovers, houseModels } from "@/lib/skillhost.ts";
import { APP_NAME } from "@/lib/brand.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";
import { refuseInPublicDemo } from "@/lib/publicdemoserver.ts";
import { q } from "@/lib/db.ts";
import { impactFacts, impactStats, MONTH_IMPACT_FACTS_SQL, MONTH_OUTCOMES_SQL, monthBounds, summarizeImpact } from "@/lib/aiusage.ts";

// Settings → AI connections: the model providers and their connections (whether a key is set and its
// last 4, never the key), the models they offer, what auto triage, the profile and Draft for me run
// on. The owner's session only.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

const page = async (me: string) => {
  const states = await providerStates(me);
  const choice = await profileChoice(me);
  const profile = resolveProfile(choice, states);
  const draft = await draftChoice(me);
  const drafter = draft === DRAFT_DEFAULT ? null : resolveModel(draft, states);
  const voice = await voiceChoice(me);
  const voicer = voice === VOICE_OFF || voice === VOICE_DEFAULT ? null : resolveModel(voice, states);
  // Whether the plan's models run things here (the cloud): then Automatic means them, not a Mac.
  const house = await houseModels(me);
  // A chosen model that can't run: why, and that the plan's models cover for it where they do.
  const covers = await houseCovers(me);
  const why = (reason: string) => (covers ? `${reason}. Until then ${APP_NAME}'s models do it.` : reason);
  const anyModel = house || states.some((s) => s.set);
  // Self-host shows the owner's own API impact & estimated cost; on the cloud Plan and usage owns
  // usage and our wholesale cost never leaves the server (M4.8).
  const usage = house
    ? undefined
    : await (async () => {
        const bounds = monthBounds();
        const [outcomeRows, factRows] = await Promise.all([q(MONTH_OUTCOMES_SQL, [me, bounds.from, bounds.to]), q(MONTH_IMPACT_FACTS_SQL, [me, bounds.from, bounds.to])]);
        const impact = summarizeImpact(outcomeRows, impactFacts(factRows[0]));
        return { month: bounds.label, stats: impactStats(impact), totalCalls: impact.totalCalls, costUsd: impact.costUsd };
      })();
  return {
    house,
    usage,
    providers: PROVIDERS,
    states,
    nextEndpoint: nextEndpoint(states),
    models: modelChoices(states),
    draft: { choice: draft, missing: drafter?.kind === "missing" ? why(drafter.reason) : null, tokens: DRAFT_TOKENS },
    voice: { choice: voice, missing: voicer?.kind === "missing" ? why(voicer.reason) : null, waiting: voice === VOICE_DEFAULT && !anyModel },
    profile: { choice, runsOn: profile.kind === "call" ? profile.label : profile.kind === "missing" ? null : profile.kind === "worker" ? "Claude Code on your worker" : house && choice === PROFILE_DEFAULT ? `${APP_NAME}'s models` : "Claude Code on your Mac", missing: profile.kind === "missing" ? why(profile.reason) : null, tokens: PROFILE_TOKENS },
    triage: (await triageSettings(me)).map((s) => {
      const r = s.model === AUTO_TRIAGE_REF ? null : resolveTriage(s.model, states);
      return { account: s.account, enabled: s.enabled, model: s.model, label: s.model === AUTO_TRIAGE_REF ? AUTO_TRIAGE_INFO.label : modelInfo(s.model, modelChoices(states)).label, missing: r?.kind === "missing" ? why(r.reason) : null };
    }),
  };
};

// A connection id: a provider's, or "openai-2" … for more endpoints.
const providerOf = (v: unknown): string => {
  const id = String(v || "");
  if (!kindOf(id)) throw new HttpError(400, "Unknown provider");
  return id;
};

export async function GET() {
  try {
    return Response.json(await page(await owner()));
  } catch (e) {
    return apiError(e);
  }
}

// { provider, key?, base?, model?, name? }: save (and check) a connection. { provider, check: true }:
// check it again. { profileModel }: what writes the profile. { draftModel }: what writes Draft for me.
// { voiceModel }: what learns the voice by kind of contact ("auto" by default).
export async function POST(req: Request) {
  try {
    const me = await owner();
    const b = (await req.json().catch(() => ({}))) as { provider?: string; key?: unknown; base?: unknown; model?: unknown; name?: unknown; check?: boolean; profileModel?: unknown; draftModel?: unknown; voiceModel?: unknown };
    let checked: { error: string | null; info: string } | null = null;
    if (b.profileModel !== undefined) await saveProfileChoice(me, b.profileModel);
    else if (b.draftModel !== undefined) await saveDraftChoice(me, b.draftModel);
    else if (b.voiceModel !== undefined) await saveVoiceChoice(me, b.voiceModel);
    else if (b.check) checked = await checkProvider(me, providerOf(b.provider));
    else {
      // The public demo keeps no keys: every visitor is the same owner (lib/publicdemo.ts).
      refuseInPublicDemo("aiKeys");
      await saveProvider(me, providerOf(b.provider), { key: b.key, base: b.base, model: b.model, name: b.name }).catch((e) => {
        throw e instanceof HttpError ? e : new HttpError(400, (e as Error).message);
      });
    }
    return Response.json({ ...(await page(me)), checked });
  } catch (e) {
    return apiError(e);
  }
}

// ?provider=google: forget the key.
export async function DELETE(req: Request) {
  try {
    const me = await owner();
    await removeProvider(me, providerOf(new URL(req.url).searchParams.get("provider")));
    return Response.json(await page(me));
  } catch (e) {
    return apiError(e);
  }
}
