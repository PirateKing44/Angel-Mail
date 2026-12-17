import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { undoItems } from "@/lib/proposals.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The batch's Undo: { items: ids that were applied }. Each comes back once.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const b = (await req.json()) as { items?: unknown };
    const items = Array.isArray(b.items) ? b.items.map(String).slice(0, 200) : [];
    return Response.json({ proposal: await undoItems(isDemo() ? DEMO_OWNER : await requireEmail(), (await ctx.params).id, items) });
  } catch (e) {
    return apiError(e);
  }
}
