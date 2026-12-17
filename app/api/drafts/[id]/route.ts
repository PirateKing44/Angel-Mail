import { apiError } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    return Response.json(await (await mailbox()).getDraft(id));
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    await (await mailbox()).deleteDraft(id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
