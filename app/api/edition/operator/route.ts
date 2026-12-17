import { DEMO_OWNER } from "@/lib/persona.ts";
import { apiError, currentEmail, isDemo, signedInAt } from "@/lib/auth.ts";
import { OPERATOR_SIGN_IN, operatorRefusal, signInIsFresh } from "@/lib/edition.ts";
import { edition } from "@/lib/editionserver.ts";
import { limited } from "@/lib/limiter.ts";

// What the /operator page shows (lib/edition.ts operator), for whoever runs the service: 404 for everyone
// else. `fresh`: whether this session may change things now, or has to sign in with Google again first.
export async function GET(req: Request) {
  try {
    const slow = await limited("edition", req);
    if (slow) return slow;
    const owner = isDemo() ? DEMO_OWNER : await currentEmail();
    const at = await signedInAt();
    const no = operatorRefusal({ operator: !!owner && edition().isOperator(owner), changes: false, signedInAt: at, now: Date.now() });
    if (no || !owner) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({ sections: await edition().operator(owner), fresh: signInIsFresh(at, Date.now()), signIn: `${OPERATOR_SIGN_IN}&hint=${encodeURIComponent(owner)}` });
  } catch (e) {
    return apiError(e);
  }
}
