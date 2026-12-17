import { apiError, requireEmail } from "@/lib/auth.ts";
import { cleanMailSettings } from "@/lib/inboxrules.ts";
import { getMailSettings, saveMailSettings } from "@/lib/mailsettings.ts";
import { auditSettings } from "@/lib/auditlog.ts";

// Settings → Inbox: send and mark done.
export async function GET() {
  try {
    return Response.json(await getMailSettings(await requireEmail()));
  } catch (e) {
    return apiError(e);
  }
}

export async function PUT(req: Request) {
  try {
    const owner = await requireEmail();
    const saved = await saveMailSettings(owner, cleanMailSettings(await req.json()));
    await auditSettings(owner, "mail");
    return Response.json(saved);
  } catch (e) {
    return apiError(e);
  }
}
