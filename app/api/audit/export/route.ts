import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { audit, listAudit, ownerActor } from "@/lib/auditlog.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { config } from "@/lib/config.ts";
import { AUDIT_KEEP_DAYS } from "@/lib/audit.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The owner's whole activity log as a JSON file (what the Activity card lists; it is also part of
// Export my data). Kept AUDIT_KEEP_DAYS, so at most a year of events.
export const maxDuration = 60;

const MAX_EVENTS = 50_000;

export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    await rateLimit("account", owner);
    const events = [];
    let before: string | undefined;
    while (events.length < MAX_EVENTS) {
      const page = await listAudit(owner, { before, limit: 1000 });
      events.push(...page.events);
      if (!page.more || !page.events.length) break;
      before = page.events.at(-1)!.id;
    }
    await audit({ owner, actor: ownerActor(), action: "audit.export", details: { rows: events.length } });
    const at = new Date().toISOString();
    const body = { app: config().app.name, format: 1, exportedAt: at, owner, keptDays: AUDIT_KEEP_DAYS, note: "Who did what and when, with ids and counts. No mail content: no bodies, subjects or recipients' addresses.", events };
    return new Response(JSON.stringify(body, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="activity-${at.slice(0, 10)}.json"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return apiError(e);
  }
}
