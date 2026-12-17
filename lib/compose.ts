import { randomBytes } from "node:crypto";
import { buildMime, type MimeFile } from "./mime.ts";
import { cidImages, cleanFiles } from "./attachments.ts";
import { extractLinks, linkify, pixelBlock, pixelUrl, rewriteLinks } from "./tracking.ts";
import { signatureBlock } from "./signature.ts";
import { sentWithBlock } from "./sentwith.ts";
import { cleanChoice, validZone } from "./remind.ts";
import type { OutgoingMail, Person } from "./types.ts";

export function validOutgoing(body: unknown): OutgoingMail {
  const b = (body || {}) as Partial<OutgoingMail>;
  const people = (v: unknown): Person[] =>
    Array.isArray(v)
      ? v
          .map((p) => ({ name: String((p as Person)?.name || ""), email: String((p as Person)?.email || "").trim().toLowerCase() }))
          .filter((p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email))
      : [];
  return {
    to: people(b.to),
    cc: people(b.cc),
    bcc: people(b.bcc),
    subject: String(b.subject || ""),
    // Typed or pasted web addresses become real links for every send, tracked or not.
    html: linkify(String(b.html || "")),
    quoteHtml: b.quoteHtml ? String(b.quoteHtml) : undefined,
    threadId: b.threadId ? String(b.threadId) : undefined,
    inReplyTo: b.inReplyTo ? String(b.inReplyTo) : undefined,
    references: b.references ? String(b.references) : undefined,
    snippetIds: Array.isArray(b.snippetIds) ? b.snippetIds.map(String).slice(0, 20) : [],
    draftId: b.draftId ? String(b.draftId) : undefined,
    aiDraftRunId: typeof b.aiDraftRunId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(b.aiDraftRunId) ? b.aiDraftRunId : undefined,
    track: b.track !== false,
    withSignature: b.withSignature !== false,
    remind: cleanChoice(b.remind),
    tz: validZone(b.tz) ? String(b.tz) : undefined,
    attachments: cleanFiles(b.attachments),
    markDone: typeof b.markDone === "boolean" ? b.markDone : undefined,
  };
}

// The body is the new text, then the tracker (if any), then the signature, the "Sent with" line when on,
// then the quoted thread.
// `files` are the bytes of m.attachments (lib/outfiles.ts); pictures in the text point at theirs.
export function mimeFor(
  from: Person,
  m: OutgoingMail,
  opts: { pixel?: string; messageId?: string; date?: Date; withBcc?: boolean; html?: string; files?: MimeFile[] } = {},
): string {
  return buildMime({
    from,
    to: m.to,
    cc: m.cc,
    bcc: opts.withBcc === false ? [] : m.bcc,
    subject: m.subject,
    html: cidImages((opts.html ?? m.html) + (opts.pixel || "") + signatureBlock(m.signatureHtml || "") + (m.sentWith ? sentWithBlock() : "") + (m.quoteHtml || "")),
    inReplyTo: m.inReplyTo,
    references: m.references,
    messageId: opts.messageId,
    date: opts.date,
    files: opts.files,
  });
}

export type PlannedCopy = { rcpt: string; person: Person; trackedId?: string; mime: string };

// Plans one tracked send: a clean copy for Sent and one copy per unique recipient, each with its
// own tracker and its own click links (none for your own address). Every copy carries the same
// files. Pure apart from random ids, so it is unit-tested.
export function planSeparateSend(
  me: Person,
  mail: OutgoingMail,
  baseUrl: string,
  opts: { date?: Date; id?: () => string; files?: MimeFile[] } = {},
): { messageId: string; clean: string; copies: PlannedCopy[]; links: string[] } {
  const id = opts.id || (() => randomBytes(12).toString("base64url"));
  const date = opts.date || new Date();
  const messageId = `<${id()}@${new URL(baseUrl).hostname}>`;
  // Only links in the new text are tracked; the quoted thread is left as it was.
  const links = extractLinks(mail.html, baseUrl);
  const seen = new Set<string>();
  const copies: PlannedCopy[] = [];
  for (const p of [...mail.to, ...mail.cc, ...mail.bcc]) {
    if (seen.has(p.email)) continue;
    seen.add(p.email);
    const trackedId = p.email === me.email.toLowerCase() ? undefined : id();
    const pixel = trackedId ? pixelBlock(pixelUrl(baseUrl, trackedId)) : "";
    const html = trackedId ? rewriteLinks(mail.html, baseUrl, trackedId) : mail.html;
    // Recipients see the real To and Cc; nobody's copy carries the Bcc line.
    copies.push({ rcpt: p.email, person: p, trackedId, mime: mimeFor(me, mail, { pixel, html, messageId, date, withBcc: false, files: opts.files }) });
  }
  return { messageId, clean: mimeFor(me, mail, { messageId, date, files: opts.files }), copies, links };
}
