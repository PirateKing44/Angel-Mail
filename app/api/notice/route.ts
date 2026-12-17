import { apiError, HttpError, isDemo, requireEmail } from "@/lib/auth.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";
import { shutNotice } from "@/lib/noticeserver.ts";

// { id }: the owner closed this notice (lib/noticeserver.ts); it stays closed until there is a new one.
export async function POST(req: Request) {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const { id } = (await req.json().catch(() => ({}))) as { id?: unknown };
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new HttpError(400, "Which notice?");
    await shutNotice(owner, id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
