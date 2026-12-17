import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { revokeToken } from "@/lib/tokens.ts";
import { setWorkerEnabled } from "@/lib/workers.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

// { enabled }: the switch. Off, the worker takes no jobs and Draft for me doesn't count on it.
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const b = (await req.json().catch(() => ({}))) as { enabled?: boolean };
    await setWorkerEnabled(await owner(), (await ctx.params).id, b.enabled === true);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}

// Revoke: the token stops working at once; the worker's next request is refused.
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await revokeToken(await owner(), (await ctx.params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
