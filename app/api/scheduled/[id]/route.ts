import { apiError, requireEmail } from "@/lib/auth.ts";
import { cancelScheduled, getScheduled, infoOf } from "@/lib/scheduledsends.ts";

// Takes one email off the schedule; it stays in Drafts. `?edit=1`: the owner is opening it to change it
// (the composer schedules it again when it closes). 409 once it has started going out.
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const owner = await requireEmail();
    const { id } = await ctx.params;
    const edit = new URL(req.url).searchParams.get("edit") === "1";
    const via = edit ? "edit" : req.headers.get("user-agent")?.match(/SterlingMailApp|AngelMailApp/) ? "iphone" : "web";
    const s = await cancelScheduled(owner, id, via);
    if (s) return Response.json({ ok: true, scheduled: infoOf(s), draftId: s.draftId, account: s.account });
    const now = await getScheduled(owner, id);
    if (!now) return Response.json({ error: "That scheduled email is gone" }, { status: 404 });
    if (now.status === "sending" || now.status === "sent") return Response.json({ error: "Too late: it has already gone out", scheduled: infoOf(now) }, { status: 409 });
    return Response.json({ ok: true, scheduled: infoOf(now), draftId: now.draftId, account: now.account });
  } catch (e) {
    return apiError(e);
  }
}
