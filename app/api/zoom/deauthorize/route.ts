import { audit } from "@/lib/auditlog.ts";
import { q } from "@/lib/db.ts";
import { limited } from "@/lib/limiter.ts";
import { log } from "@/lib/log.ts";
import { asSystem, withAccount } from "@/lib/scope.ts";
import { FORGET_ZOOM_USER_SQL, readNotice, urlValidation, verifyZoomNotice } from "@/lib/zoomauth.ts";

// Zoom's notices to the Angel Mail app (ZOOM.1, needed for the Zoom App Marketplace): public, but only
// notices signed with the app's secret token (ZOOM_WEBHOOK_SECRET_TOKEN) in the last 5 minutes are read,
// and only two kinds: Zoom checking this address (endpoint.url_validation) and someone removing Angel
// Mail from their Zoom account (app_deauthorized), which deletes that Zoom user's connections. 404 when
// the token isn't set, 401 for anything unsigned. Nothing else is read or kept.
export async function POST(req: Request) {
  const slow = await limited("push", req);
  if (slow) return slow;
  const secret = process.env.ZOOM_WEBHOOK_SECRET_TOKEN?.trim() || "";
  if (!secret) return new Response(null, { status: 404 });
  const body = await req.text();
  if (body.length > 20_000) return new Response(null, { status: 413 });
  const ok = verifyZoomNotice(secret, { signature: req.headers.get("x-zm-signature"), timestamp: req.headers.get("x-zm-request-timestamp") }, body, Date.now());
  if (!ok) return new Response(null, { status: 401 });
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  const notice = readNotice(parsed);
  if (notice?.kind === "validate") return Response.json(urlValidation(secret, notice.plainToken));
  if (notice?.kind === "removed") {
    // The signature already proves the notice is this app's (the secret token is per app), whether it
    // came from its development or its production credentials.
    const gone = await asSystem("zoom-deauthorize", () => q<{ owner_email: string; account_id: string }>(FORGET_ZOOM_USER_SQL, [notice.userId]));
    for (const g of gone) await withAccount(g.account_id, () => audit({ owner: g.owner_email, actor: { kind: "system", id: "zoom" }, action: "zoom.disconnect", details: { via: "zoom" } }));
    log.info("zoom.removed", { connections: gone.length });
  }
  return new Response(null, { status: 204 });
}
