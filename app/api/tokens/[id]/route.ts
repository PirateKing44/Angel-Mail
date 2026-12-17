import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { revokeToken, setCanSend, setMayAct, setPaused } from "@/lib/tokens.ts";
import { cleanPermissions } from "@/lib/propose.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// { canSend }, { paused } (off/on) and/or { mayAct: ["read", "star", "label"] } (what the agent may do without asking).
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const b = (await req.json()) as { canSend?: boolean; paused?: boolean; mayAct?: unknown };
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const id = (await ctx.params).id;
    if (b.mayAct !== undefined) await setMayAct(owner, id, cleanPermissions(b.mayAct));
    if (b.canSend !== undefined) await setCanSend(owner, id, b.canSend === true);
    if (b.paused !== undefined) await setPaused(owner, id, b.paused === true);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await revokeToken(isDemo() ? DEMO_OWNER : await requireEmail(), (await ctx.params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
