import { config } from "@/lib/config.ts";
import { currentEmail, isDemo, apiError } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { listAccounts } from "@/lib/accounts.ts";
import { setupStatus } from "@/lib/setup.ts";
import { edition } from "@/lib/editionserver.ts";
import { noticeFor } from "@/lib/noticeserver.ts";
import { demoResetSoon, publicDemoInfo } from "@/lib/publicdemoserver.ts";

export async function GET() {
  try {
    const email = await currentEmail();
    // `setup`: nobody can sign in yet (an edition that takes sign-ups needs no ALLOWED_EMAILS), so the client opens /setup instead of the sign-in button.
    // `signUp`: the edition takes new sign-ups (lib/edition.ts), with an invite code field when it asks
    // for one and the page to see before Google (`guide`, /signup); absent on a self-hosted copy.
    const signUp = edition().signIn.signUp();
    if (!email) return Response.json({ signedIn: false, demo: false, ...(setupStatus(process.env, signUp !== null, config().tenancy === "multi").configured ? {} : { setup: true }), ...(signUp ? { signUp: { inviteOnly: signUp.inviteOnly, guide: !!signUp.guide } } : {}) });
    // An owner who may not use the app yet (the cloud: no subscription) is sent where they can.
    if (!isDemo()) {
      const access = await edition().access(email);
      if (!access.ok) return Response.json({ signedIn: true, demo: false, access });
    }
    // The public demo starts over on a schedule (lib/publicdemo.ts) and says so in a banner.
    await demoResetSoon();
    const me = await (await mailbox()).me();
    const accounts = isDemo() ? [{ email: me.email, name: me.name, primary: true }] : await listAccounts(email);
    const publicDemo = publicDemoInfo();
    const notice = await noticeFor(email);
    return Response.json({ signedIn: true, demo: isDemo(), me, accounts, ...(publicDemo ? { publicDemo } : {}), ...(notice ? { notice } : {}) });
  } catch (e) {
    return apiError(e);
  }
}
