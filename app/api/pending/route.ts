import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { listPending, listQueue, toItem, waitingCount } from "@/lib/pending.ts";
import { openCounts } from "@/lib/proposals.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The agent review queue. `?queue=1`: waiting items and recent history as queue items (the web queue,
// the iPhone app); `?counts=1`: only the badge's numbers, agent drafts waiting and open proposal batches
// per inbox; without either, the old shape: open send requests (and `?all=1` everything).
export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    if (params.get("counts") === "1") {
      const [drafts, proposals] = await Promise.all([waitingCount(owner), openCounts(owner)]);
      return Response.json({ drafts, proposals });
    }
    if (params.get("queue") === "1") {
      const items = (await listQueue(owner, { limit: Number(params.get("limit")) || 60 })).map(toItem);
      return Response.json({ items, waiting: items.filter((i) => i.status === "waiting").length });
    }
    return Response.json({ pending: await listPending(owner, params.get("all") !== "1") });
  } catch (e) {
    return apiError(e);
  }
}
