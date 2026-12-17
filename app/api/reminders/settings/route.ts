import { apiError, requireEmail } from "@/lib/auth.ts";
import { getSettings, saveSettings } from "@/lib/reminders.ts";
import { cleanSettings } from "@/lib/remind.ts";
import { auditSettings } from "@/lib/auditlog.ts";

// Settings → Reminders: the default reminder, which sent mail gets one by itself, weekdays only.
export async function GET() {
  try {
    return Response.json(await getSettings(await requireEmail()));
  } catch (e) {
    return apiError(e);
  }
}

export async function PUT(req: Request) {
  try {
    const owner = await requireEmail();
    const saved = await saveSettings(owner, cleanSettings(await req.json()));
    await auditSettings(owner, "reminders");
    return Response.json(saved);
  } catch (e) {
    return apiError(e);
  }
}
