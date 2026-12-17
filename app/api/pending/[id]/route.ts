import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { validOutgoing } from "@/lib/compose.ts";
import { cleanNote } from "@/lib/queue.ts";
import { decidePending, ensureDraft, getPending, recheck, toItem } from "@/lib/pending.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Deciding needs the owner's browser session; an agent's bearer token cannot reach this route.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

export const maxDuration = 120;

// `?open=1`: about to open it in the composer, so a waiting item from before the queue gets its Gmail
// draft. `?check=1`: its draft wasn't found, so see now whether it was sent or deleted elsewhere.
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = (await ctx.params).id;
    const params = new URL(req.url).searchParams;
    const p = params.get("open") === "1" ? await ensureDraft(await owner(), id) : params.get("check") === "1" ? await recheck(await owner(), id) : await getPending(await owner(), id);
    return p ? Response.json({ pending: p, item: toItem(p) }) : Response.json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return apiError(e);
  }
}

// { decision: "send" | "return" | "discard" (or the old "reject"), mail?: what the composer holds, note?: for return }
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const body = (await req.json()) as { decision?: string; mail?: unknown; note?: unknown };
    const decision = body.decision;
    if (decision !== "send" && decision !== "reject" && decision !== "return" && decision !== "discard")
      return Response.json({ error: "decision must be send, return or discard" }, { status: 400 });
    if (decision === "send") await rateLimit("send", await owner());
    const edited = decision === "send" && body.mail ? validOutgoing(body.mail) : undefined;
    if (edited && !edited.to.length && !edited.cc.length && !edited.bcc.length) return Response.json({ error: "Add a recipient" }, { status: 400 });
    const p = await decidePending(await owner(), (await ctx.params).id, decision, "page", { edited, note: cleanNote(body.note) });
    return Response.json({ pending: p, item: toItem(p) });
  } catch (e) {
    return apiError(e);
  }
}
