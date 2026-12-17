import { limited } from "@/lib/limiter.ts";
import { asSystem } from "@/lib/scope.ts";
import { healthReport } from "@/lib/health.ts";
import { healthFacts } from "@/lib/healthfacts.ts";

// Public health check (lib/health.ts): 200 when it can serve mail, 503 when not. No data. The /status
// page reads this too.
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(req: Request) {
  const slow = await limited("health", req, undefined, NO_STORE);
  if (slow) return slow;
  // Facts about the whole server (the oldest waiting job of any account), so across accounts.
  const { status, body } = healthReport(await asSystem("health", healthFacts));
  return Response.json(body, { status, headers: NO_STORE });
}
