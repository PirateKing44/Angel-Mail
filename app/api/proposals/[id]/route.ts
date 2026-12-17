import { after } from "next/server";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { decidedBy } from "@/lib/owner.ts";
import { decideProposal, getProposal } from "@/lib/proposals.ts";
import { runUnsubscribe, UNDO_GRACE_MS } from "@/lib/unsubscribe.ts";
import { log } from "@/lib/log.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Approving can start unsubscribes, which may drive a headless browser in the background.
export const maxDuration = 120;

// Deciding needs the owner's session; an agent's bearer token cannot reach this route.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const p = await getProposal(await owner(), (await ctx.params).id);
    return p ? Response.json({ proposal: p }) : Response.json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return apiError(e);
  }
}

// { approve?: itemIds | "all" | "on", dismiss?: itemIds | "all", via?: "iphone" }. "on" approves the
// items whose switch is on and dismisses the others. Returns the proposal and
// the ids just applied (for the batch's Undo).
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const me = await owner();
    const b = (await req.json()) as { approve?: unknown; dismiss?: unknown; via?: string };
    const list = (v: unknown) => (v === "all" ? ("all" as const) : Array.isArray(v) ? v.map(String).slice(0, 200) : undefined);
    const r = await decideProposal(me, (await ctx.params).id, { approve: b.approve === "on" ? "on" : list(b.approve), dismiss: list(b.dismiss) }, await decidedBy(me, b.via));
    // An unsubscribe starts after the same 6 s undo window ⌘D has; Undo before then cancels it.
    for (const id of r.unsubscribes)
      after(async () => {
        await new Promise((res) => setTimeout(res, UNDO_GRACE_MS));
        await runUnsubscribe(me, id).catch((e) => log.error("unsubscribe", e));
      });
    return Response.json({
      proposal: r.proposal,
      applied: r.items.filter((i) => i.status === "applied").map((i) => i.id),
      failed: r.items.filter((i) => i.status === "failed").map((i) => ({ id: i.id, error: i.result?.note || "" })),
    });
  } catch (e) {
    return apiError(e);
  }
}
