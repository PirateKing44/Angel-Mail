import { limited } from "@/lib/limiter.ts";
import { handleSetup } from "@/lib/setup.ts";
import { setupDeps } from "@/lib/setupserver.ts";

// The first-run setup page's API (lib/setup.ts): GET the state, POST writes the non-secret lines to
// .env.local on a dev server. 404 on a set-up server unless the owner is signed in.
export const dynamic = "force-dynamic";

async function run(req: Request): Promise<Response> {
  const slow = await limited("auth", req);
  if (slow) return slow;
  return handleSetup(req, setupDeps());
}

export const GET = run;
export const POST = run;
