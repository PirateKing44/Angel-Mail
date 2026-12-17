import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { auditSettings } from "@/lib/auditlog.ts";
import { mailbox } from "@/lib/mail.ts";
import { cleanSignature } from "@/lib/signature.ts";
import { saveSignature } from "@/lib/store.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// The signature the composer shows under the text and Send adds, for the inbox in use.
export async function GET() {
  try {
    return Response.json(await (await mailbox()).signature());
  } catch (e) {
    return apiError(e);
  }
}

// Save a signature written in Sterling Mail ("" = no signature), or null to go back to the one
// found in the inbox's sent mail.
export async function PUT(req: Request) {
  try {
    const box = await mailbox();
    const b = (await req.json()) as { html?: unknown };
    const html = b.html === null ? null : cleanSignature(String(b.html ?? ""));
    if (html !== null && html.length > 20_000) return Response.json({ error: "That signature is too long" }, { status: 400 });
    const inbox = (await box.me()).email;
    await saveSignature(inbox, html);
    await auditSettings(isDemo() ? DEMO_OWNER : await requireEmail(), "signature", inbox);
    return Response.json(await box.signature());
  } catch (e) {
    return apiError(e);
  }
}
