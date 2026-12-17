import { DEMO_OWNER } from "@/lib/persona.ts";
import { apiError, currentEmail, isDemo, requireEmail, signedInAt } from "@/lib/auth.ts";
import { editionRoute, isOperatorPath, operatorRefusal } from "@/lib/edition.ts";
import { edition } from "@/lib/editionserver.ts";
import { limited } from "@/lib/limiter.ts";

// The edition's own routes (lib/edition.ts): /api/edition/<path> is whatever the running edition
// registered for <path>; a self-hosted copy registers none, so every path here is 404. A route needs the
// owner's session (or the demo) unless the edition marks it public, and a public one checks its caller
// itself (the cloud's billing webhook checks the payment provider's signature). Operator routes are behind
// one lock (lib/edition.ts operatorRefusal), checked here before any of them runs: signed out, a customer
// or an agent's token all get the 404 of a path that doesn't exist.
export const maxDuration = 60;

async function handle(method: "GET" | "POST", req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  try {
    const slow = await limited("edition", req);
    if (slow) return slow;
    const path = (await ctx.params).path || [];
    const route = editionRoute(edition(), path);
    const fn = route?.[method];
    if (isOperatorPath(route, path)) {
      const who = isDemo() ? DEMO_OWNER : await currentEmail();
      const no = operatorRefusal({ operator: !!who && edition().isOperator(who), changes: method !== "GET", signedInAt: await signedInAt(), now: Date.now() });
      if (no) return Response.json({ error: no.error, ...(no.signIn ? { signIn: no.signIn } : {}) }, { status: no.status });
      if (!fn) return Response.json({ error: "Not found" }, { status: 404 });
      return await fn(req, { owner: who, path });
    }
    if (!route || !fn) return Response.json({ error: "Not found" }, { status: 404 });
    const owner = route.public ? null : isDemo() ? DEMO_OWNER : await requireEmail();
    return await fn(req, { owner, path });
  } catch (e) {
    return apiError(e);
  }
}

export const GET = (req: Request, ctx: { params: Promise<{ path: string[] }> }) => handle("GET", req, ctx);
export const POST = (req: Request, ctx: { params: Promise<{ path: string[] }> }) => handle("POST", req, ctx);
