import { apiError, isDemo } from "@/lib/auth.ts";
import { accountFor } from "@/lib/accounts.ts";
import { contentDisposition, safeFilename } from "@/lib/attachments.ts";
import { parseFileRefs } from "@/lib/threadfiles.ts";
import { MAX_ZIP_BYTES, uniqueNames, ZipWriter } from "@/lib/zip.ts";
import type { AttachmentFile } from "@/lib/mail.ts";
import { log } from "@/lib/log.ts";

// "Download all" (UI.11): the files named in ?files=<messageId>:<partId>,… from the inbox in
// ?account= (the owner's own or one linked to them, as for one attachment), as one .zip named
// ?name=. Each file is read from Gmail and sent on at once, so the archive streams; a file that is
// gone is left out. At most MAX_ZIP_FILES files and MAX_ZIP_BYTES in all (lib/zip.ts).

export const maxDuration = 120;

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const refs = parseFileRefs(url.searchParams.get("files"));
    if (!refs) return Response.json({ error: "Name the files to put in the zip" }, { status: 400 });
    let read: (messageId: string, partId: string) => Promise<AttachmentFile | null>;
    if (isDemo()) {
      const { DemoProvider } = await import("@/lib/demo.ts");
      const p = new DemoProvider();
      read = (m, part) => p.attachment(m, part);
    } else {
      const account = await accountFor(url.searchParams.get("account") || req.headers.get("x-sm-account"));
      const { GmailProvider } = await import("@/lib/gmail.ts");
      const p = new GmailProvider(account);
      read = (m, part) => p.attachment(m, part);
    }
    // The first file is read before answering, so a wrong inbox or a missing file is a plain error.
    const first = await read(refs[0].messageId, refs[0].partId);
    if (!first && refs.length === 1) return Response.json({ error: "Attachment not found" }, { status: 404 });

    const zip = new ZipWriter();
    const used: string[] = [];
    let total = 0;
    let next = 1;
    let pending: AttachmentFile | null = first;
    const started = Date.now();
    const put = (c: ReadableStreamDefaultController<Uint8Array>, f: AttachmentFile) => {
      total += f.data.length;
      if (total > MAX_ZIP_BYTES) throw new Error("These files are too big to zip together; download them one at a time");
      const name = uniqueNames([...used, safeFilename(f.filename)]).pop()!;
      used.push(name);
      for (const chunk of zip.add(name, f.data)) c.enqueue(chunk);
    };
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          if (pending) {
            put(c, pending);
            pending = null;
            return;
          }
          while (next < refs.length) {
            const r = refs[next++];
            const f = await read(r.messageId, r.partId);
            if (f) return put(c, f);
          }
          c.enqueue(zip.finish());
          c.close();
          log.info("attachments.zip", { files: zip.count, bytes: total, ms: Date.now() - started });
        } catch (e) {
          log.warn("attachments.zip_failed", { files: zip.count, error: e instanceof Error ? e.message : String(e) });
          c.error(e);
        }
      },
    });
    const name = safeFilename(url.searchParams.get("name") || "").replace(/\.zip$/i, "") || "Attachments";
    return new Response(stream, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": contentDisposition(`${name}.zip`, true),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
      },
    });
  } catch (e) {
    return apiError(e);
  }
}
