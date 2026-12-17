import "server-only";
import { HttpError } from "./auth.ts";
import { MAX_ATTACH_BYTES, effectiveMime, inlineIds, overLimit, quotedImages, type OutgoingFile } from "./attachments.ts";
import { filesSize, type MimeFile } from "./mime.ts";
import { readUpload } from "./uploads.ts";
import type { MailProvider } from "./mail.ts";
import type { OutgoingMail } from "./types.ts";

// Reads the bytes of every file on an outgoing email, right before it is sent or saved as a draft.
// Uploads come from the store (only the owner's own), mailbox files from Gmail. Pictures the writer
// deleted from the text are left out; pictures in the quoted email ride along while they fit.

export type LoadedMail = { mail: OutgoingMail; files: MimeFile[]; uploads: string[] };

async function bytesOf(box: MailProvider, owner: string | undefined, f: OutgoingFile): Promise<{ data: Uint8Array; mimeType: string; filename: string }> {
  if (f.source.kind === "upload") {
    if (!owner) throw new HttpError(400, "Files need a signed-in owner");
    return { data: await readUpload(owner, f.source.key), mimeType: f.mimeType, filename: f.filename };
  }
  const a = await box.attachment(f.source.messageId, f.source.partId);
  if (!a) throw new HttpError(410, `${f.filename || "A file"} is no longer in the mailbox. Remove it and attach it again.`);
  // The mailbox's own name and type win over what the request said, except a name the writer kept.
  return { data: a.data, mimeType: a.mimeType, filename: f.filename && f.filename !== "attachment" && !f.id.startsWith("q.") ? f.filename : a.filename };
}

export async function loadFiles(box: MailProvider, owner: string | undefined, sending: OutgoingMail): Promise<LoadedMail> {
  const quote = quotedImages(sending.quoteHtml || "");
  const mail: OutgoingMail = { ...sending, quoteHtml: sending.quoteHtml ? quote.html : undefined };
  const used = inlineIds(mail.html + (mail.quoteHtml || ""));
  const wanted = (sending.attachments || []).filter((f) => !f.inline || used.has(f.id));
  const claimed = wanted.reduce((n, f) => n + f.size, 0);
  const early = overLimit(claimed);
  if (early) throw new HttpError(413, early);

  const files: MimeFile[] = [];
  for (const f of wanted) {
    const b = await bytesOf(box, owner, f);
    files.push({ filename: b.filename, mimeType: effectiveMime(b.mimeType, b.filename), data: b.data, cid: f.inline ? f.id : undefined });
  }
  const over = overLimit(filesSize(files));
  if (over) throw new HttpError(413, over);

  // Quoted pictures: added while they fit; one that doesn't stays a link (as before attachments).
  let total = filesSize(files);
  for (const q of quote.files) {
    if (!used.has(q.id)) continue;
    const b = await bytesOf(box, owner, q).catch(() => null);
    if (!b || total + b.data.byteLength > MAX_ATTACH_BYTES) continue;
    total += b.data.byteLength;
    files.push({ filename: b.filename, mimeType: b.mimeType, data: b.data, cid: q.id });
  }
  if (files.some((f) => f.cid)) {
    // Quoted pictures that did not fit go back to their link.
    const kept = new Set(files.map((f) => f.cid).filter(Boolean));
    mail.quoteHtml = mail.quoteHtml?.replace(/<img\b([^>]*?)\bdata-sm-cid="(q\.[^"]+)"([^>]*)>/g, (tag, a, id: string, b) => {
      if (kept.has(id)) return tag;
      const [, messageId, ...part] = id.split(".");
      return `<img${a}src="/api/attachments/${messageId}/${part.join(".")}"${b}>`;
    });
  } else if (sending.quoteHtml) mail.quoteHtml = sending.quoteHtml;
  mail.attachments = wanted;
  const uploads = wanted.flatMap((f) => (f.source.kind === "upload" ? [f.source.key] : []));
  return { mail, files, uploads };
}
