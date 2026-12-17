import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { auditSettings } from "@/lib/auditlog.ts";
import { monthSpend, saveTriageSettings, triageSettings } from "@/lib/autorun.ts";
import { AUTO_TRIAGE_INFO, AUTO_TRIAGE_OWN, AUTO_TRIAGE_REF, FREQUENCIES, modelInfo, notRunning, resolveTriage, triageChoices, triageMenu, type TriageFacts } from "@/lib/autotriage.ts";
import { providerStates } from "@/lib/aikeys.ts";
import { houseCovers, houseModels } from "@/lib/skillhost.ts";
import { listWorkers } from "@/lib/workers.ts";
import { listTokens } from "@/lib/tokens.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Auto triage settings (Agent proposals → Auto triage): per inbox on/off, how often, which model;
// with the last run of each and this month's spend. The owner's session only.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

// `models`: what can run here (lib/autotriage.ts triageMenu), Automatic first, plus any an inbox still
// uses after it stopped being able to. `missing` says why a model can't run now (no key, no model chosen),
// `waiting` why an inbox that is on isn't really being sorted.
async function view(me: string) {
  const [inboxes, states, house, fallback, workers, tokens] = await Promise.all([triageSettings(me), providerStates(me), houseModels(me), houseCovers(me), listWorkers(me), listTokens(me)]);
  const models = [house ? AUTO_TRIAGE_INFO : AUTO_TRIAGE_OWN, ...triageChoices(states)];
  for (const s of inboxes) if (!models.some((m) => m.id === s.model)) models.splice(models.length - 2, 0, modelInfo(s.model, models));
  const missing = Object.fromEntries(models.filter((m) => m.id !== AUTO_TRIAGE_REF).map((m) => [m.id, resolveTriage(m.id, states)]).flatMap(([id, r]) => (typeof r === "object" && r.kind === "missing" ? [[id, r.reason]] : [])));
  const on = workers.filter((w) => w.enabled);
  const facts: TriageFacts = {
    missing,
    ai: house || states.some((s) => s.set) || on.length > 0,
    workers: { any: on.length > 0, online: on.some((w) => w.online) },
    agents: tokens.some((t) => !t.paused),
    fallback,
  };
  const waiting = Object.fromEntries(inboxes.flatMap((s) => (notRunning(s, facts, Date.now()) ? [[s.account, notRunning(s, facts, Date.now())!]] : [])));
  return { inboxes, models: triageMenu(models, facts, inboxes.map((s) => s.model)), frequencies: FREQUENCIES, missing, waiting };
}

export async function GET() {
  try {
    const me = await owner();
    return Response.json({ ...(await view(me)), month: await monthSpend(me) });
  } catch (e) {
    return apiError(e);
  }
}

// { account, enabled?, everyHours?, model? }
export async function POST(req: Request) {
  try {
    const me = await owner();
    const b = (await req.json().catch(() => ({}))) as { account?: string; enabled?: unknown; everyHours?: unknown; model?: unknown };
    await saveTriageSettings(me, String(b.account || ""), {
      enabled: typeof b.enabled === "boolean" ? b.enabled : undefined,
      everyHours: b.everyHours !== undefined ? Number(b.everyHours) : undefined,
      model: typeof b.model === "string" ? b.model : undefined,
    });
    await auditSettings(me, "autotriage", String(b.account || ""));
    return Response.json(await view(me));
  } catch (e) {
    return apiError(e);
  }
}
