import { apiError, isDemo } from "@/lib/auth.ts";
import { accountFor } from "@/lib/accounts.ts";
import { attachmentHeaders } from "@/lib/attachments.ts";

// One attachment, streamed from Gmail for the inbox named by ?account= (or x-sm-account), which must
// be the signed-in owner's or linked to them. ?download=1 saves it; otherwise PDFs, images and plain
// text open in the browser and everything else downloads (lib/attachments.ts attachmentHeaders).

export async function GET(req: Request, ctx: { params: Promise<{ messageId: string; partId: string }> }) {
  try {
    const { messageId, partId } = await ctx.params;
    const url = new URL(req.url);
    const download = url.searchParams.get("download") === "1";
    let file;
    if (isDemo()) {
      const { DemoProvider } = await import("@/lib/demo.ts");
      file = await new DemoProvider().attachment(messageId, partId);
    } else {
      const account = await accountFor(url.searchParams.get("account") || req.headers.get("x-sm-account"));
      const { GmailProvider } = await import("@/lib/gmail.ts");
      file = await new GmailProvider(account).attachment(messageId, partId);
    }
    if (!file) return Response.json({ error: "Attachment not found" }, { status: 404 });
    return new Response(file.data as BodyInit, { headers: attachmentHeaders(file.filename, file.mimeType, file.data.length, download) });
  } catch (e) {
    return apiError(e);
  }
}
