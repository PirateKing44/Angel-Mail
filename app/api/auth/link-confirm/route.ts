import { HttpError, apiError, requireEmail } from "@/lib/auth.ts";
import { keepGrant } from "@/lib/google.ts";
import { linkAccount } from "@/lib/accounts.ts";
import { forOwner } from "@/lib/tenants.ts";
import { useNonce } from "@/lib/session.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { openLinkCode } from "@/lib/linkconfirm.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";

// The Mac or iPhone app hands back the code it got after adding an inbox in the system browser
// (lib/linkconfirm.ts). Only a session of the owner who started it links the inbox, once (SEC.2).
export async function POST(req: Request) {
  try {
    await rateLimitIp("auth", req);
    const owner = await requireEmail();
    const body = (await req.json().catch(() => ({}))) as { code?: unknown };
    const g = openLinkCode(String(body.code || ""), owner);
    if (!g || !(await useNonce(g.nonce))) throw new HttpError(400, "Adding this inbox took too long or was already done. Add it again.");
    await keepGrant(owner, g.inbox, g.name, { ...g.tokens });
    await forOwner(owner, () => linkAccount(owner, g.inbox));
    await audit({ owner, actor: ownerActor(), action: "inbox.link", inbox: g.inbox, details: { via: "app" } });
    return Response.json({ account: g.inbox });
  } catch (e) {
    return apiError(e);
  }
}
