import { apiError, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { validOutgoing } from "@/lib/compose.ts";
import { performSend } from "@/lib/sendmail.ts";
import { rateLimit } from "@/lib/limiter.ts";

// Files: read from storage or Gmail and sent once per recipient over SMTP.
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    await rateLimit("send", owner);
    const mail = validOutgoing(await req.json());
    if (!mail.to.length && !mail.cc.length && !mail.bcc.length) return Response.json({ error: "Add a recipient" }, { status: 400 });
    const out = await performSend(await mailbox(), mail, owner);
    if (!out.delivered.length) return Response.json({ error: `Not sent: ${out.failed.map((f) => `${f.rcpt} (${f.error})`).join("; ")}` }, { status: 502 });
    return Response.json({ ok: true, ...out });
  } catch (e) {
    return apiError(e);
  }
}
