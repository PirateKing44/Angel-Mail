import { apiError, HttpError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { getIdentity, getPersona, keepStudying, overview, personaFor, profileRunner, resetIdentity, savePersona, startStudy, studyStep } from "@/lib/learning.ts";
import { STUDY_DAYS } from "@/lib/habits.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// "How you use email" (components/LearningPage.tsx) for the inbox in x-sm-account: the mailbox
// study's progress and what it found, the action log's last 30 days, and the persona the agents
// write as. The owner's session only. Nothing here uses AI or changes mail.
export const maxDuration = 120;

const ctx = async () => {
  const owner = isDemo() ? DEMO_OWNER : await requireEmail();
  const box = await mailbox();
  const me = await box.me();
  return { owner, box, account: me.email.toLowerCase(), name: me.name };
};

// `persona` is what the owner saved; `autoAbout` the signature's stand-in shown when "about" is empty.
const page = async (c: Awaited<ReturnType<typeof ctx>>) => ({
  account: c.account,
  persona: await getPersona(c.owner, c.account, c.name),
  autoAbout: (await personaFor(c.owner, c.account, c.box)).autoAbout,
  identity: await getIdentity(c.owner, c.account),
  ...(await profileFields(c.owner)),
  ...(await overview(c.owner, c.account)),
});

// hasKey: the server writes the profile itself (Settings → AI connections), with `profileModel`.
const profileFields = async (owner: string) => {
  const r = await profileRunner(owner);
  return { hasKey: r.kind === "call", profileModel: r.kind === "call" ? r.label : null };
};

export async function GET() {
  try {
    return Response.json(await page(await ctx()));
  } catch (e) {
    return apiError(e);
  }
}

// { action: "start", days? }: read again from the start (the first study starts by itself).
// { action: "continue" }: the next step (the page calls this while a study runs; it also starts one
// that never ran and picks up one that stopped on an error).
// { action: "persona", name, about }: who the agents write as.
// { action: "rewrite" }: write the profile of who the owner is again (the next step does it).
export async function POST(req: Request) {
  try {
    const c = await ctx();
    const b = (await req.json().catch(() => ({}))) as { action?: string; days?: unknown; name?: unknown; about?: unknown };
    if (b.action === "start") {
      const days = [30, 90, 180, 365].includes(Number(b.days)) ? Number(b.days) : STUDY_DAYS;
      await startStudy(c.owner, c.account, days);
      await studyStep(c.owner, c.account, 20_000, c.box);
    } else if (b.action === "continue") {
      await keepStudying(c.owner, c.account, 20_000, c.box);
    } else if (b.action === "rewrite") {
      await resetIdentity(c.owner, c.account);
      await keepStudying(c.owner, c.account, 20_000, c.box);
    } else if (b.action === "persona") {
      await savePersona(c.owner, c.account, { name: b.name, about: b.about }, c.name);
    } else throw new HttpError(400, "Unknown action");
    return Response.json(await page(c));
  } catch (e) {
    return apiError(e);
  }
}
