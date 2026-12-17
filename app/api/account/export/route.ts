import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { exportOwnerData } from "@/lib/accountdata.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Export my data (Settings → Account): a JSON file of every row this app stores for the signed-in
// owner (lib/datamap.ts lists the tables), secrets left out. The mail itself stays in Gmail.
export const maxDuration = 60;

export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    await rateLimit("account", owner);
    const data = await exportOwnerData(owner);
    const day = data.exportedAt.slice(0, 10);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="angel-mail-data-${day}.json"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return apiError(e);
  }
}
