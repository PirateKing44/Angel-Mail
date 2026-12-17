import { verifyPurpose, mayKeepSession } from "@/lib/auth.ts";
import { appUrl } from "@/lib/google.ts";
import { startSession, useNonce } from "@/lib/session.ts";
import { limited } from "@/lib/limiter.ts";
import { fromOurApp, openedDirectly } from "@/lib/fetchsite.ts";

// The Mac app opens this with the code from sterlingmail://auth to sign itself in.
export async function GET(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  // Only the apps redeem a code: the Mac app loads this itself, the iPhone app fetches it. A link
  // someone sent, opened in a browser or clicked inside the app, would sign that browser into the
  // sender's account, so it is refused (SEC.2, security audit C6).
  if (!openedDirectly(req) || !fromOurApp(req)) return new Response("Sign in from the Angel Mail app.", { status: 403 });
  const token = new URL(req.url).searchParams.get("token") || "";
  const h = await verifyPurpose(token, "handoff");
  if (!h || !(await mayKeepSession(h.email)) || !(await useNonce(h.nonce))) {
    return new Response("This sign-in link has expired or was already used. Sign in again.", { status: 400 });
  }
  await startSession(h.email, "app");
  return Response.redirect(`${appUrl()}/`);
}
