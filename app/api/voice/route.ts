import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { getVoice, saveVoice } from "@/lib/voicedraft.ts";
import { ownerLabel } from "@/lib/brand.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";
import { auditSettings } from "@/lib/auditlog.ts";

// The voice file for the inbox in x-sm-account (Draft for me, lib/voice.ts). The owner's session only.
const ctx = async () => {
  const owner = isDemo() ? DEMO_OWNER : await requireEmail();
  const me = await (await mailbox()).me();
  return { owner, account: me.email.toLowerCase(), name: ownerLabel(null, me.name) };
};

export async function GET() {
  try {
    const c = await ctx();
    // name: the inbox's first name, for the editor's example ("Sign off …").
    return Response.json({ account: c.account, name: c.name, voice: await getVoice(c.owner, c.account), hasKey: !!process.env.ANTHROPIC_API_KEY });
  } catch (e) {
    return apiError(e);
  }
}

// { text }: replaces the voice file.
export async function PUT(req: Request) {
  try {
    const c = await ctx();
    const b = (await req.json().catch(() => ({}))) as { text?: unknown };
    const voice = await saveVoice(c.owner, c.account, b.text);
    await auditSettings(c.owner, "voice", c.account);
    return Response.json({ account: c.account, voice, hasKey: !!process.env.ANTHROPIC_API_KEY });
  } catch (e) {
    return apiError(e);
  }
}
