import { apiError, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { confirmed } from "@/lib/forever.ts";
import { deleteGroupSlice, scanGroup } from "@/lib/forever-server.ts";

// A slice of a bulk delete reads and deletes in batches for up to 20 s.
export const maxDuration = 60;

// Free up space (roadmap CL.1, lib/forever.ts CLEANUP_GROUPS): ?group=<id>&max=<n> is what that group
// finds now, with sizes, the biggest first.
export async function GET(req: Request) {
  try {
    await requireEmail();
    const url = new URL(req.url);
    return Response.json(await scanGroup(await mailbox(), url.searchParams.get("group"), Number(url.searchParams.get("max")) || 20));
  } catch (e) {
    return apiError(e);
  }
}

// Everything in a group, deleted forever, one slice per call: { group, confirm: "delete" }. Answers
// { deleted, more }; the page calls again while `more`. Empty Trash and Empty Spam are the groups
// "trash" and "spam".
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    await rateLimit("forever", owner);
    const body = (await req.json().catch(() => ({}))) as { group?: unknown; confirm?: unknown };
    if (!confirmed(body.confirm)) return Response.json({ error: "Type delete to confirm: this can't be undone." }, { status: 400 });
    return Response.json({ ok: true, ...(await deleteGroupSlice(owner, await mailbox(), body.group)) });
  } catch (e) {
    return apiError(e);
  }
}
