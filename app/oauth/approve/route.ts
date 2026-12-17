import { currentEmail, verifyConsent } from "@/lib/auth.ts";
import { q } from "@/lib/db.ts";
import { NOT_ALLOWED, errorRedirect, issueCode, validRedirectUri, withParams, type AuthRequest } from "@/lib/oauth.ts";
import { originOf } from "@/lib/oauthhttp.ts";
import { capital } from "@/lib/brand.ts";
import { ownerName } from "@/lib/owner.ts";
import { limited } from "@/lib/limiter.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";
import { log } from "@/lib/log.ts";

// The consent form's answer. The session cookie is SameSite=Lax, so another site can't post this;
// the signed ticket carries the request exactly as /oauth/authorize checked it.
export async function POST(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("This isn't the sign-in form.", { status: 400 });
  const consent = await verifyConsent(String(form.get("ticket") || ""));
  const email = await currentEmail();
  if (!consent || !email || consent.email !== email) return new Response("This sign-in page expired. Start the connection again from the app.", { status: 400 });
  const r = consent.request as unknown as AuthRequest;
  // Checked again here, so a ticket signed under older rules can't send a code somewhere refused now.
  if (!validRedirectUri(r.redirectUri)) return new Response(NOT_ALLOWED, { status: 400 });
  const origin = originOf(req);
  const back = (to: string) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store" } });
  if (form.get("decision") !== "allow") {
    log.info("oauth denied", { client: r.clientName || "unnamed" });
    return back(errorRedirect(r.redirectUri, "access_denied", `${capital(await ownerName(email))} cancelled the connection`, r.state, origin));
  }
  const label = String(form.get("label") || "").trim().slice(0, 60) || "Agent";
  const code = await issueCode(q, email, r, label, form.get("can_send") === "1");
  log.info("oauth approved", { client: r.clientName || "unnamed", redirectKind: r.redirectKind, label });
  // The audit log: the owner allowed an app to connect (the connection's row is made when the app
  // trades the code, lib/oauth.ts exchangeCode).
  await audit({ owner: email, actor: ownerActor(), action: "token.create", details: { kind: "oauth", canSend: form.get("can_send") === "1" } });
  return back(withParams(r.redirectUri, { code, state: r.state, iss: origin }));
}
