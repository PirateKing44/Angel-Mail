import { cookies } from "next/headers";
import { OWNER_COOKIE, SESSION_COOKIE, apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { deleteOwnerData } from "@/lib/accountdata.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Delete my account (Settings → Account). POST { confirm: the signed-in address, typed }. Removes every
// row this app keeps for the owner (lib/datamap.ts), their waiting uploads, and Google's permission
// (each refresh token revoked with Google), then signs out. The mailbox in Gmail is never touched.
// In the demo it only starts the demo over.
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    await rateLimit("account", owner);
    const b = (await req.json().catch(() => ({}))) as { confirm?: unknown };
    if (String(b.confirm ?? "").trim().toLowerCase() !== owner) {
      return Response.json({ error: `Type ${owner} to confirm.` }, { status: 400 });
    }
    const out = await deleteOwnerData(owner);
    if (!out.demo) {
      const jar = await cookies();
      jar.delete(SESSION_COOKIE);
      jar.delete(OWNER_COOKIE);
    }
    return Response.json({ ok: true, ...out });
  } catch (e) {
    return apiError(e);
  }
}
