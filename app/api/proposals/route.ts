import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { historyCount, listProposals } from "@/lib/proposals.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Agent proposals (web and iPhone): only open batches. `?history=1` lists the decided and expired
// ones of the last 30 days instead (History), which are then deleted. `history` counts what is there,
// in all and per inbox.
export async function GET(req: Request) {
  try {
    const me = isDemo() ? DEMO_OWNER : await requireEmail();
    const url = new URL(req.url);
    const history = url.searchParams.get("history") === "1";
    // `?account=` limits it to one inbox (Agent proposals shows the inbox the owner is in).
    const account = url.searchParams.get("account") || undefined;
    const proposals = await listProposals(me, { limit: history ? 100 : 40, history, account });
    return Response.json({ proposals, open: history ? 0 : proposals.length, history: await historyCount(me) });
  } catch (e) {
    return apiError(e);
  }
}
