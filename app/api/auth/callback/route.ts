import { cookies } from "next/headers";
import { exchangeCode, appUrl } from "@/lib/google.ts";
import { HttpError, currentEmail, signPurpose, verifyPurpose } from "@/lib/auth.ts";
import { linkAccount } from "@/lib/accounts.ts";
import { startSession, useNonce } from "@/lib/session.ts";
import { newId } from "@/lib/store.ts";
import { limited } from "@/lib/limiter.ts";
import { accountOf, forOwner } from "@/lib/tenants.ts";
import { edition } from "@/lib/editionserver.ts";
import { safeNext, signInNext, type Admission } from "@/lib/edition.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";
import { makeLinkCode } from "@/lib/linkconfirm.ts";

const toApp = (path: string) => new Response(null, { status: 302, headers: { location: `sterlingmail://${path}` } });
// Send sign-in refusals back to the styled sign-in page instead of a dead-end plain-text error.
const signInError = (msg: string) => Response.redirect(`${appUrl()}/?auth_error=${encodeURIComponent(msg.slice(0, 220))}`);

export async function GET(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  const url = new URL(req.url);
  const jar = await cookies();
  const expected = jar.get("sm_oauth_state")?.value;
  const mode = jar.get("sm_oauth_mode")?.value || "signin";
  const ticket = jar.get("sm_link_ticket")?.value || "";
  const next = jar.get("sm_next")?.value || "";
  // An invite code the sign-in page sent along (a sign-up while the edition asks for one).
  const invite = jar.get("sm_invite")?.value || "";
  // A referral code from a /?ref= link, for a new account's onSignUp.
  const ref = jar.get("sm_ref")?.value || "";
  jar.delete("sm_next");
  jar.delete("sm_invite");
  jar.delete("sm_ref");
  jar.delete("sm_oauth_state");
  jar.delete("sm_oauth_mode");
  jar.delete("sm_link_ticket");
  if (!expected || url.searchParams.get("state") !== expected) return signInError("Sign-in expired. Please try again.");
  const code = url.searchParams.get("code");
  if (!code) {
    const err = url.searchParams.get("error");
    return signInError(err === "access_denied" ? "Google sign-in was canceled." : `Google sign-in didn't finish${err ? ` (${err})` : ""}.`);
  }

  const fromApp = mode.startsWith("app-");
  const linking = mode.endsWith("link");
  // Adding another inbox: the signed-in owner vouches for it, so it need not be on ALLOWED_EMAILS or ALLOWED_DOMAINS.
  // From the Mac app the owner is proven by the ticket its session issued; in the browser, by the session.
  // A ticket is spent here, so a copy of it can't add a second inbox (SEC.2).
  const fromTicket = async () => {
    const t = await verifyPurpose(ticket, "link");
    return t && (await useNonce(t.nonce)) ? t.email : null;
  };
  const linkOwner = linking ? ((fromApp ? await fromTicket() : await currentEmail()) ?? null) : null;
  // Who may come in is the edition's call (lib/edition.ts; self-host: ALLOWED_EMAILS / ALLOWED_DOMAINS),
  // made before anything is stored. The inbox's tokens are kept in the account of whoever it is for
  // (lib/tenants.ts).
  const ed = edition();
  // From an app, an added inbox isn't linked here: its grant goes back to the app sealed, and a session
  // of the ticket's owner links it (lib/linkconfirm.ts, app/api/auth/link-confirm; SEC.2).
  if (linking && fromApp) {
    if (!linkOwner) return new Response("Sign in first, then add another inbox.", { status: 401 });
    const g = await exchangeCode(code, () => null, { keep: false });
    const sealed = makeLinkCode({ owner: linkOwner, inbox: g.email, name: g.name, tokens: g.tokens!, nonce: newId(16) });
    return toApp(`linked?account=${encodeURIComponent(sealed)}`);
  }
  let admission = null as Admission | null;
  let email: string, verified: boolean;
  try {
    ({ email, verified } = await exchangeCode(code, async (e, v) => {
      if (linking) return linkOwner;
      admission = await ed.signIn.admit({ email: e, verified: v, invite });
      return admission.ok ? e : null;
    }));
  } catch (e) {
    // Our own refusals (no refresh token, an inbox another account already has) in their own words.
    if (e instanceof HttpError) return new Response(e.message, { status: e.status });
    throw e;
  }

  if (linking) {
    const owner = linkOwner;
    if (!owner) return new Response("Sign in first, then add another inbox.", { status: 401 });
    try {
      await forOwner(owner, () => linkAccount(owner, email));
    } catch (e) {
      // The plan's mailbox limit (lib/accounts.ts), which records the refusal.
      if (e instanceof HttpError) return new Response(e.message, { status: e.status });
      throw e;
    }
    await audit({ owner, actor: ownerActor(), action: "inbox.link", inbox: email, details: { via: "web" } });
    return Response.redirect(`${appUrl()}/?account=${encodeURIComponent(email)}`);
  }

  // Only an address Google has verified signs in: the allowlist and an account already made are keyed
  // on the address (SEC.2).
  if (!verified) return signInError("Google hasn't verified this address yet. Verify it with Google, then sign in again.");
  if (!admission?.ok) return signInError(admission?.message || `${email} is not allowed to use this mailbox.`);
  const admitted = admission;
  // A new account: the edition starts it (the cloud: its trial). Self-host never has one.
  if (admitted.isNew) await forOwner(email, async () => ed.onSignUp(email, await accountOf(email), ref ? { ...admitted, ref } : admitted));

  if (fromApp) {
    // Single-use code the app exchanges at /api/auth/handoff to get its own session.
    return toApp(`auth?token=${await signPurpose("handoff", email, "2m", newId(16))}`);
  }
  await startSession(email);
  return Response.redirect(`${appUrl()}${signInNext(next) ?? safeNext(admitted.next)}`);
}
