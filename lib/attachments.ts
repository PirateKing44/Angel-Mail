// Pure helpers for attachment downloads (app/api/attachments). No imports, so tests and the client
// can use them.

// Types a browser may show in place. Everything else is sent as a download: an attachment is
// written by whoever sent the email, and HTML or SVG shown from our own address could run script
// with the owner's session. PDFs open in the browser's own viewer, which does not run page script.
const INLINE = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "text/plain"]);

export function canPreview(mimeType: string): boolean {
  return INLINE.has(normalMime(mimeType));
}

export function normalMime(mimeType: string): string {
  return (mimeType || "").split(";")[0].trim().toLowerCase();
}

// Many senders label everything application/octet-stream; the extension is a better guess for the
// types we preview. Only maps to types in INLINE, so a guess can never make something unsafe inline.
const BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
};

export function effectiveMime(mimeType: string, filename: string): string {
  const m = normalMime(mimeType);
  if (m && m !== "application/octet-stream") return m;
  const ext = (filename.split(".").pop() || "").toLowerCase();
  return BY_EXT[ext] || m || "application/octet-stream";
}

// A file name a download can carry: no path, no control characters, no quotes.
export function safeFilename(name: string): string {
  const base = (name || "").split(/[\\/]/).pop() || "";
  const clean = base
    .replace(/[\u0000-\u001f\u007f"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean && clean !== "." && clean !== ".." ? clean.slice(0, 200) : "attachment";
}

// RFC 6266 Content-Disposition with an ASCII fallback and the full name in RFC 5987 encoding, so
// "4% addendum.pdf" or "Résumé.pdf" arrive with their real names.
export function contentDisposition(filename: string, download: boolean): string {
  const name = safeFilename(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/[%\\]/g, "_");
  const star = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${star}`;
}

// Types a browser would run script in; they are only ever sent as plain bytes.
const SCRIPTABLE = new Set(["text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml", "text/javascript", "application/javascript", "application/x-shockwave-flash"]);

// Response headers for one attachment. `download` forces a save; types that are not safe to show
// are always saved.
export function attachmentHeaders(filename: string, mimeType: string, size: number, download: boolean): Record<string, string> {
  const type = effectiveMime(mimeType, filename);
  const inline = !download && canPreview(type);
  return {
    "content-type": inline ? (type === "text/plain" ? "text/plain; charset=utf-8" : type) : SCRIPTABLE.has(type) ? "application/octet-stream" : type,
    "content-disposition": contentDisposition(filename, !inline),
    "content-length": String(size),
    "x-content-type-options": "nosniff",
    // Nothing in an attachment may run script or load anything, even if a browser tried to render it.
    ...(type === "application/pdf" ? {} : { "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox" }),
    "cache-control": "private, max-age=3600",
    "referrer-policy": "no-referrer",
  };
}

// Which inbox a request may read: the signed-in owner's own, or one linked to them. `null` means
// refuse. `asked` comes from the x-sm-account header or the ?account= of a download link.
export function pickAccount(owner: string, asked: string | null | undefined, linked: (account: string) => boolean): string | null {
  const a = (asked || "").trim().toLowerCase();
  if (!a || a === owner) return owner;
  return linked(a) ? a : null;
}

// The download address for one attachment. The inbox rides in the query because a plain link or
// <img> cannot carry the x-sm-account header.
export function attachmentUrl(account: string, messageId: string, partId: string, download = false): string {
  const q = new URLSearchParams();
  if (account) q.set("account", account);
  if (download) q.set("download", "1");
  const s = q.toString();
  return `/api/attachments/${encodeURIComponent(messageId)}/${encodeURIComponent(partId)}${s ? `?${s}` : ""}`;
}

// "1.2 MB", "38 KB".
export function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// What the card's icon shows.
export function fileKind(filename: string, mimeType: string): "pdf" | "image" | "doc" | "sheet" | "slides" | "zip" | "audio" | "video" | "text" | "file" {
  const m = effectiveMime(mimeType, filename);
  const ext = (filename.split(".").pop() || "").toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (/^(docx?|rtf|odt|pages)$/.test(ext) || m.includes("wordprocessing") || m === "application/msword") return "doc";
  if (/^(xlsx?|csv|ods|numbers)$/.test(ext) || m.includes("spreadsheet") || m.includes("excel")) return "sheet";
  if (/^(pptx?|odp|key)$/.test(ext) || m.includes("presentation") || m.includes("powerpoint")) return "slides";
  if (/^(zip|rar|7z|gz|tgz|tar)$/.test(ext) || m.includes("zip") || m.includes("compressed")) return "zip";
  if (m.startsWith("text/")) return "text";
  return "file";
}

// ---------- Files on an email being written ----------

// Gmail refuses more than 25 MB of attachments in one email. Counted on the files' own bytes, the
// way Gmail counts; encoded for sending that is about 34 MB, inside the 35 MB Gmail
// accepts over SMTP and the API. (Gmail swaps bigger files for a Google Drive link; Sterling Mail
// asks you to remove one for now.)
export const MAX_ATTACH_BYTES = 25_000_000;

export function overLimit(total: number): string | null {
  if (total <= MAX_ATTACH_BYTES) return null;
  // In the same decimal megabytes as the limit, so 25.4 never reads as "25 MB".
  return `Attachments can be up to 25 MB in total (Gmail's limit). These come to ${(total / 1_000_000).toFixed(1)} MB: remove one, or share the big file as a link.`;
}

// Where a file on an outgoing email is kept until it is sent: an upload (Vercel Blob, or a folder on
// this Mac in development), or a file already in the mailbox (the email being forwarded, the saved
// draft), read from Gmail when it is needed.
export type FileSource = { kind: "upload"; key: string } | { kind: "gmail"; messageId: string; partId: string };

// `id` names the file in the composer; for a picture in the text it is also its Content-ID.
export type OutgoingFile = { id: string; filename: string; mimeType: string; size: number; inline?: boolean; source: FileSource };

// Letters, digits and . _ - @ (Content-IDs from other mail apps look like image001.png@01DA…).
const ID = /^[A-Za-z0-9._@-]{1,100}$/;

// What the server accepts from a request: well-formed entries only, at most 50.
export function cleanFiles(v: unknown): OutgoingFile[] {
  if (!Array.isArray(v)) return [];
  const out: OutgoingFile[] = [];
  for (const raw of v.slice(0, 50)) {
    const f = (raw || {}) as Partial<OutgoingFile>;
    const s = (f.source || {}) as Partial<{ kind: string; key: string; messageId: string; partId: string }>;
    let source: FileSource | null = null;
    if (s.kind === "upload" && typeof s.key === "string" && /^[A-Za-z0-9/._ -]{1,300}$/.test(s.key) && !s.key.includes("..")) source = { kind: "upload", key: s.key };
    else if (s.kind === "gmail" && typeof s.messageId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(s.messageId) && typeof s.partId === "string" && /^[0-9]+(\.[0-9]+)*$/.test(s.partId))
      source = { kind: "gmail", messageId: s.messageId, partId: s.partId };
    if (!source || typeof f.id !== "string" || !ID.test(f.id)) continue;
    out.push({
      id: f.id,
      filename: safeFilename(String(f.filename || "")),
      mimeType: normalMime(String(f.mimeType || "")) || "application/octet-stream",
      size: Math.max(0, Number(f.size) || 0),
      inline: !!f.inline,
      source,
    });
  }
  return out;
}

// Pictures in the text are written in the composer as <img data-sm-cid="…">. Which of them are still
// there (the writer may have deleted one).
export function inlineIds(html: string): Set<string> {
  return new Set([...html.matchAll(/<img\b[^>]*\bdata-sm-cid="([^"]+)"/gi)].map((m) => m[1]));
}

// For sending: each such picture points at its part (`cid:`), and the composer-only attribute goes.
export function cidImages(html: string): string {
  return html.replace(/<img\b[^>]*\bdata-sm-cid="([^"]+)"[^>]*>/gi, (tag, id: string) => {
    const rest = tag
      .replace(/\s(?:src|data-sm-cid)="[^"]*"/gi, "")
      .replace(/^<img\b/i, "");
    return `<img src="cid:${id}"${rest}`;
  });
}

// The other way, for a saved draft opened again: cid: pictures show through the download route and
// carry data-sm-cid so they go back to cid: when sent.
export function cidToComposer(html: string, url: (cid: string) => string | null): string {
  return html.replace(/<img\b([^>]*?)\bsrc=(["'])cid:([^"']+)\2([^>]*)>/gi, (tag, a: string, _q: string, id: string, b: string) => {
    const u = url(id);
    return u ? `<img${a}src="${u}" data-sm-cid="${id.replace(/"/g, "")}"${b}>` : tag;
  });
}

// Pictures in a quoted or forwarded email are shown in Sterling Mail through the download route
// (thread() rewrote their cid: links). Sent like that they would be broken links for the reader, so
// they go out as parts of this email again, the way Gmail forwards them.
export function quotedImages(html: string): { html: string; files: OutgoingFile[] } {
  const files: OutgoingFile[] = [];
  const out = html.replace(/<img\b([^>]*?)\bsrc=(["'])\/api\/attachments\/([A-Za-z0-9_-]{1,64})\/([0-9.]{1,20})(?:\?[^"']*)?\2([^>]*)>/gi, (tag, a: string, _q, messageId: string, partId: string, b: string) => {
    if (!/^[0-9]+(\.[0-9]+)*$/.test(partId)) return tag;
    const id = `q.${messageId}.${partId}`;
    if (!files.some((f) => f.id === id)) files.push({ id, filename: `image-${partId}`, mimeType: "image/*", size: 0, inline: true, source: { kind: "gmail", messageId, partId } });
    return `<img${a}data-sm-cid="${id}"${b}>`;
  });
  return { html: out, files };
}
