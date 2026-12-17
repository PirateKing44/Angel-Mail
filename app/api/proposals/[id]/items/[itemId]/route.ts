import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { decidedBy } from "@/lib/owner.ts";
import { editProposalItem, removeProposalItem } from "@/lib/proposals.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// One item of a proposal, before the owner approves: PATCH changes it (its switch, its action, the
// reminder's time, the label, the reply's text); DELETE is the × that takes it out of the batch.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());
type Ctx = { params: Promise<{ id: string; itemId: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  try {
    const { id, itemId } = await ctx.params;
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const edit = {
      included: typeof b.included === "boolean" ? b.included : undefined,
      action: typeof b.action === "string" ? b.action : undefined,
      when: typeof b.when === "string" ? b.when : undefined,
      at: b.at === null ? null : typeof b.at === "number" ? b.at : undefined,
      label: typeof b.label === "string" ? b.label : undefined,
      body: typeof b.body === "string" ? b.body : undefined,
    };
    return Response.json({ proposal: await editProposalItem(await owner(), id, itemId, edit) });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    const { id, itemId } = await ctx.params;
    const via = new URL(req.url).searchParams.get("via");
    const me = await owner();
    return Response.json({ proposal: await removeProposalItem(me, id, itemId, await decidedBy(me, via)) });
  } catch (e) {
    return apiError(e);
  }
}
