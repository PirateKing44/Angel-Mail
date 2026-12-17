import { apiError, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { deleteConversations } from "@/lib/forever-server.ts";

// Shred and Delete forever (roadmap CL.1, lib/forever.ts): { ids: Gmail thread ids, how: "shred" |
// "delete", confirm: true }. Whole conversations are deleted from Gmail for good, skipping Trash, and
// Angel Mail forgets its own records of them. The owner's session only: no agent token or worker
// reaches this route (they are refused by requireEmail), and no MCP tool does the same.
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    await rateLimit("forever", owner);
    const body = (await req.json().catch(() => ({}))) as { ids?: unknown; how?: unknown; confirm?: unknown };
    if (body.confirm !== true) return Response.json({ error: "Confirm first: this can't be undone." }, { status: 400 });
    const how = body.how === "delete" ? "delete" : body.how === "shred" ? "shred" : null;
    if (!how) return Response.json({ error: "Bad request" }, { status: 400 });
    return Response.json({ ok: true, ...(await deleteConversations(owner, await mailbox(), body.ids, how)) });
  } catch (e) {
    return apiError(e);
  }
}
