import { cookies } from "next/headers";
import { authUrl } from "@/lib/google.ts";
import { newId } from "@/lib/store.ts";
import { limited } from "@/lib/limiter.ts";
import { signInNext } from "@/lib/edition.ts";

// ?link=1 adds another Google inbox to the signed-in owner instead of signing in.
// ?app=1 means the Mac app opened this in the system browser (Google refuses sign-in inside
// embedded app windows); the result is handed back to the app through sterlingmail://.
// ?ticket=… (with link and app) is the app session's proof of who is adding the inbox.
// ?invite=… goes along to the callback for a sign-up that needs an invite code.
// ?ref=… a referral code (a /?ref= link) goes along the same way, for the edition's onSignUp.
export async function GET(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  const p = new URL(req.url).searchParams;
  const link = p.get("link") === "1";
  const app = p.get("app") === "1";
  const state = newId(16);
  const opts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge: 600, path: "/" };
  const jar = await cookies();
  jar.set("sm_oauth_state", state, opts);
  jar.set("sm_oauth_mode", `${app ? "app-" : ""}${link ? "link" : "signin"}`, opts);
  // ?next=/oauth/authorize?… returns there after signing in (an app connecting by OAuth); /operator too.
  const next = p.get("next") || "";
  if (signInNext(next) && !app && !link) jar.set("sm_next", next.slice(0, 4000), opts);
  else jar.delete("sm_next");
  // ?invite=… a sign-up's invite code (the edition's sign-in page, lib/edition.ts), read by the callback.
  const invite = (p.get("invite") || "").trim();
  if (invite && /^[A-Za-z0-9-]{4,64}$/.test(invite) && !link) jar.set("sm_invite", invite, opts);
  else jar.delete("sm_invite");
  const ref = (p.get("ref") || "").trim();
  if (ref && /^[A-Za-z0-9-]{4,64}$/.test(ref) && !link) jar.set("sm_ref", ref, opts);
  else jar.delete("sm_ref");
  const ticket = p.get("ticket");
  if (ticket) jar.set("sm_link_ticket", ticket, opts);
  else jar.delete("sm_link_ticket");
  // ?hint=email pre-selects the account, e.g. when an inbox is asked to grant calendar access.
  return Response.redirect(authUrl(state, link, (p.get("hint") || "").slice(0, 200)));
}
