import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { listAudit } from "@/lib/auditlog.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Settings → Account → Activity: the signed-in owner's audit log (lib/audit.ts), newest first.
// ?group=sends|review|proposals|agents|access|account (else everything), ?before=<id> for the next page.
export async function GET(req: Request) {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const u = new URL(req.url);
    return Response.json(await listAudit(owner, { group: u.searchParams.get("group") || undefined, before: u.searchParams.get("before") || undefined, limit: 50 }), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return apiError(e);
  }
}
