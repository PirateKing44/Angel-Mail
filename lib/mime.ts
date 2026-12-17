import type { Person } from "./types.ts";

// Address parsing and MIME building for Gmail's raw send. Pure, so it is unit-tested.

// `Name <address>`, `"Name" <address>` or a bare address. Parsed by position rather than with a
// regex, so a sender's From header with a long run of spaces can't make it slow (SEC.2); the result
// is the same as the pattern it replaces, /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.
export function parsePerson(raw: string): Person {
  const s = raw.trim();
  const lt = s.indexOf("<");
  if (lt >= 0 && s.endsWith(">") && s.length - 1 > lt + 1) {
    const email = s.slice(lt + 1, -1);
    let name = s.slice(0, lt).trimEnd();
    if (name.startsWith('"')) name = name.slice(1);
    if (name.endsWith('"')) name = name.slice(0, -1);
    if (!email.includes(">") && !name.includes('"')) return { name: name.trim(), email: email.trim().toLowerCase() };
  }
  return { name: "", email: s.replace(/^<|>$/g, "").toLowerCase() };
}

// An address someone can be sent to: no spaces, line breaks or other control characters, so a
// recipient string can never add a header line of its own (SEC.2). validOutgoing (lib/compose.ts) holds sends to the same shape.
export const sendableAddress = (email: string): boolean => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email);

export function parsePeople(header: string | undefined): Person[] {
  if (!header) return [];
  // Split on commas that are not inside quotes.
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of header) {
    if (ch === '"') quoted = !quoted;
    if (ch === "," && !quoted) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(parsePerson).filter((p) => p.email.includes("@"));
}

export function displayName(p: Person): string {
  if (p.name) return p.name;
  return p.email.split("@")[0];
}

export function firstName(p: Person): string {
  return displayName(p).split(/\s+/)[0];
}

function encodeWord(s: string): string {
  // RFC 2047 for non-ASCII header values.
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

// RFC 2047 encoded words of at most 64 characters each (a long file name becomes several, joined by
// a space, which decoders drop between encoded words). Never splits a character.
export function encodeWords(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let chunk = "";
  for (const ch of s) {
    // 39 bytes of UTF-8 is 52 base64 characters, plus the 12 of =?UTF-8?B?…?=: a folded line with
    // `filename="` in front stays under 78.
    if (Buffer.byteLength(chunk + ch, "utf8") > 39) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(" ");
}

// A file name as MIME parameters: `name="…"` for Content-Type and `filename="…"` plus the RFC 2231
// `filename*` form for Content-Disposition. Mail apps differ in which they read: Gmail, Apple Mail and
// Outlook all take the RFC 2047 words in the quoted value; RFC 2231 is the standard one. Long
// RFC 2231 values are split into numbered continuations of at most 78 characters a line.
export function fileParams(filename: string): { name: string; disposition: string } {
  const clean = (filename || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]/g, "_")
    .trim() || "attachment";
  const quoted = (v: string) => `"${v.replace(/[\\"]/g, "\\$&")}"`;
  const plain = /^[\x20-\x7e]*$/.test(clean);
  // Encoded words are folded onto their own lines (decoders drop the space between two of them).
  const value = plain ? quoted(clean) : `"${encodeWords(clean).replace(/ /g, "\r\n ")}"`;
  if (plain && clean.length <= 60) return { name: `name=${value}`, disposition: `filename=${value}` };
  const pct = Array.from(new TextEncoder().encode(clean), (b) =>
    /[A-Za-z0-9!#$&+\-.^_`|~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, "0")}`,
  ).join("");
  const pieces: string[] = [];
  for (let i = 0; i < pct.length; ) {
    let end = Math.min(i + 54, pct.length);
    // Keep each %XX escape whole.
    while (end < pct.length && end > i && pct.lastIndexOf("%", end - 1) > end - 3) end--;
    pieces.push(pct.slice(i, end));
    i = end;
  }
  const star =
    pieces.length === 1
      ? `filename*=UTF-8''${pieces[0]}`
      : pieces.map((p, i) => `filename*${i}*=${i === 0 ? "UTF-8''" : ""}${p}`).join(";\r\n ");
  return { name: `name=${value}`, disposition: `filename=${value};\r\n ${star}` };
}

// Control characters (a line break above all) never reach a header line: they would start a new one.
const noControls = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ");

export function formatPerson(p: Person): string {
  const email = noControls(p.email).replace(/\s+/g, "");
  const plain = noControls(p.name).trim();
  if (!plain) return email;
  const name = /[",;<>@]/.test(plain) ? `"${plain.replace(/"/g, "'")}"` : plain;
  return `${encodeWord(name)} <${email}>`;
}

// Each <a … href="…">text</a> through `fn`, found by position: a body full of unclosed links can't
// make it slow (SEC.2). Same result as the lazy regex it replaces,
// /<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, except that a tag can't run past the next '<'.
export function mapLinks(html: string, fn: (href: string, text: string) => string): string {
  const lower = html.toLowerCase();
  const open = /<a [^<>]*>/gi;
  let out = "";
  let at = 0;
  for (;;) {
    open.lastIndex = at;
    const m = open.exec(html);
    if (!m) break;
    const end = m.index + m[0].length;
    const href = /^[\s\S]*href="([^"<]+)"/i.exec(m[0]);
    if (!href) {
      out += html.slice(at, end);
      at = end;
      continue;
    }
    const close = lower.indexOf("</a>", end);
    if (close < 0) break;
    out += html.slice(at, m.index) + fn(href[1], html.slice(end, close));
    at = close + 4;
  }
  return out + html.slice(at);
}

// Tags out of a text without the backtracking of /<[^>]+>/: a tag can't run past the next '<', so a
// stray '<' before a tag is kept as text (SEC.2).
export const stripTags = (s: string, by = "") => s.replace(/<[^<>]+>/g, by);

// <style>…</style> (or another element) taken out with everything in it, found by position rather
// than with /<style[\s\S]*?<\/style>/gi, which rescans to the end from every unclosed one (SEC.2).
export function dropBlocks(html: string, tag: string, by = ""): string {
  const lower = html.toLowerCase();
  const start = `<${tag}`;
  const end = `</${tag}>`;
  let out = "";
  let at = 0;
  for (;;) {
    const i = lower.indexOf(start, at);
    if (i < 0) break;
    const j = lower.indexOf(end, i);
    if (j < 0) break;
    out += html.slice(at, i) + by;
    at = j + end.length;
  }
  return out + html.slice(at);
}

export function htmlToText(html: string): string {
  return stripTags(
    mapLinks(
      dropBlocks(html, "style")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
        .replace(/<li[^<>]*>/gi, "• "),
      (href, text) => (text === href ? href : `${text} (${href})`),
    ),
  )
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// An email's words as whoever reads it sees them, for the owner's approval (lib/agent.ts previewOf): when in
// doubt it shows too much, never too little. Only what every HTML reader takes for a tag goes ("<" and then a
// letter, "/", "!" or "?"); style and script text stays; pictures are listed, since they can carry words; and
// an email with an element whose inside is shown as typed (<xmp>, <textarea>, …) is shown as its source.
const AS_TYPED = /<\/?(xmp|plaintext|textarea|title|noembed|noframes|noscript|iframe|listing|template|svg|math|select|object)[\s/>]/i;
export function approvalText(html: string): string {
  const pictures = [...html.matchAll(/<img\b[^<>]*>/gi)].map((m) => /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(m[0])?.[1] || "no address");
  const backgrounds = [...html.matchAll(/url\(([^()<>]{1,500})\)/gi)].map((m) => m[1].replace(/["'\s]|&quot;/g, ""));
  const listed = [...new Set([...pictures, ...backgrounds])].slice(0, 50).map((p) => `[picture: ${p.slice(0, 300)}]`);
  const words = AS_TYPED.test(html)
    ? `[shown as its source, because parts of it can't be shown as text]\n${html}`
    : html
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
        .replace(/<a\b[^<>]*\bhref\s*=\s*["']?([^"'\s<>]+)[^<>]*>/gi, "[link: $1] ")
        .replace(/<[A-Za-z/!?][^<>]*>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#(\d{1,7});/g, (m, n) => (Number(n) > 0 && Number(n) < 0x110000 ? String.fromCodePoint(Number(n)) : m))
        .replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => (parseInt(n, 16) > 0 && parseInt(n, 16) < 0x110000 ? String.fromCodePoint(parseInt(n, 16)) : m))
        .replace(/&amp;/g, "&");
  return [words.replace(/\n{3,}/g, "\n\n").trim(), ...listed].filter(Boolean).join("\n");
}

function b64Lines(s: string): string {
  return (Buffer.from(s, "utf8").toString("base64").match(/.{1,76}/g) || []).join("\r\n");
}

// A file going out with an email. `cid` makes it a picture shown in the text (`<img src="cid:…">`,
// sent inline in multipart/related); without it, an attachment.
export type MimeFile = { filename: string; mimeType: string; data: Uint8Array; cid?: string };

// Base64 of a file, cached per byte array: a tracked send writes the same files into the Sent copy
// and every recipient's copy, and 25 MB encoded once per copy adds up.
const encoded = new WeakMap<Uint8Array, string>();
function fileBase64(data: Uint8Array): string {
  let b = encoded.get(data);
  if (b === undefined) {
    const all = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
    const lines: string[] = [];
    for (let i = 0; i < all.length; i += 76) lines.push(all.slice(i, i + 76));
    b = lines.join("\r\n");
    encoded.set(data, b);
  }
  return b;
}

// Content types are written by us from what the browser or Gmail said; keep only a plain type/subtype.
function safeType(t: string): string {
  const m = (t || "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(m) ? m : "application/octet-stream";
}

function filePart(f: MimeFile): string {
  const p = fileParams(f.filename);
  return [
    `Content-Type: ${safeType(f.mimeType)}; ${p.name}`,
    `Content-Disposition: ${f.cid ? "inline" : "attachment"}; ${p.disposition}`,
    "Content-Transfer-Encoding: base64",
    ...(f.cid ? [`Content-ID: <${f.cid}>`, `X-Attachment-Id: ${f.cid}`] : []),
    "",
    fileBase64(f.data),
  ].join("\r\n");
}

// The size Gmail counts: every file's bytes. Gmail refuses more than 25 MB of attachments in one
// email (lib/attachments.ts MAX_ATTACH_BYTES).
export function filesSize(files: MimeFile[]): number {
  return files.reduce((n, f) => n + f.data.byteLength, 0);
}

export type MimeInput = {
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  inReplyTo?: string;
  references?: string;
  boundary?: string;
  // Every copy of one send shares this, so the Sent copy and each recipient's copy thread as one email.
  messageId?: string;
  date?: Date;
  files?: MimeFile[];
};

// Plain text and HTML as multipart/alternative. With files: pictures shown in the text wrap it in
// multipart/related, attachments in multipart/mixed (mixed > related > alternative, as Gmail sends).
export function buildMime(m: MimeInput): string {
  const boundary = m.boundary || `sm_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const files = m.files || [];
  const inline = files.filter((f) => f.cid);
  const attached = files.filter((f) => !f.cid);
  const headers = [
    `From: ${formatPerson(m.from)}`,
    m.to.length ? `To: ${m.to.map(formatPerson).join(", ")}` : "",
    m.cc.length ? `Cc: ${m.cc.map(formatPerson).join(", ")}` : "",
    m.bcc.length ? `Bcc: ${m.bcc.map(formatPerson).join(", ")}` : "",
    `Subject: ${encodeWord(noControls(m.subject))}`,
    `Date: ${(m.date || new Date()).toUTCString().replace("GMT", "+0000")}`,
    m.messageId ? `Message-ID: ${noControls(m.messageId)}` : "",
    m.inReplyTo ? `In-Reply-To: ${noControls(m.inReplyTo)}` : "",
    m.references || m.inReplyTo ? `References: ${noControls([m.references, m.inReplyTo].filter(Boolean).join(" "))}` : "",
    "MIME-Version: 1.0",
  ].filter(Boolean);
  const alternative = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(htmlToText(m.html)),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(`<!doctype html><html><body>${m.html}</body></html>`),
    `--${boundary}--`,
  ].join("\r\n");
  let type = `multipart/alternative; boundary="${boundary}"`;
  let body = alternative;
  if (inline.length) {
    const b = `${boundary}_r`;
    body = [`--${b}`, `Content-Type: ${type}`, "", body, ...inline.flatMap((f) => [`--${b}`, filePart(f)]), `--${b}--`].join("\r\n");
    type = `multipart/related; boundary="${b}"`;
  }
  if (attached.length) {
    const b = `${boundary}_m`;
    body = [`--${b}`, `Content-Type: ${type}`, "", body, ...attached.flatMap((f) => [`--${b}`, filePart(f)]), `--${b}--`].join("\r\n");
    type = `multipart/mixed; boundary="${b}"`;
  }
  return [...headers, `Content-Type: ${type}`, "", body, ""].join("\r\n");
}

// Reads a message built above (or any simple MIME message) back into its HTML and files. Used by the
// demo mailbox, which keeps what was "sent", and by the tests.
export type ParsedMime = { headers: Record<string, string>; html: string; text: string; files: (MimeFile & { inline: boolean })[] };

function splitHead(raw: string): { head: string; body: string } {
  const i = raw.indexOf("\r\n\r\n");
  return i < 0 ? { head: raw, body: "" } : { head: raw.slice(0, i), body: raw.slice(i + 4) };
}

function headerMap(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

function param(value: string, name: string): string {
  // RFC 2231 (possibly continued) first, then the quoted value with RFC 2047 words.
  const cont = [...value.matchAll(new RegExp(`${name}\\*(\\d+)?\\*?=([^;]+)`, "gi"))];
  if (cont.length) {
    const joined = cont
      .sort((a, b) => Number(a[1] || 0) - Number(b[1] || 0))
      .map((c) => c[2].trim().replace(/^"|"$/g, ""))
      .join("");
    const v = joined.replace(/^[^']*'[^']*'/, "");
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  }
  const m = value.match(new RegExp(`(?:^|;)\\s*${name}="((?:[^"\\\\]|\\\\.)*)"`, "i")) || value.match(new RegExp(`(?:^|;)\\s*${name}=([^;\\s]+)`, "i"));
  return m ? decodeWords(m[1].replace(/\\(.)/g, "$1")) : "";
}

export function decodeWords(s: string): string {
  return s
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_m, enc: string, v: string) =>
      enc.toUpperCase() === "B" ? Buffer.from(v, "base64").toString("utf8") : Buffer.from(v.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_x, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8"),
    );
}

export function parseMime(raw: string): ParsedMime {
  const top = splitHead(raw);
  const out: ParsedMime = { headers: headerMap(top.head), html: "", text: "", files: [] };
  const walkPart = (headers: Record<string, string>, body: string) => {
    const type = headers["content-type"] || "text/plain";
    const boundary = param(type, "boundary");
    if (/^multipart\//i.test(type) && boundary) {
      const pieces = body.split(`--${boundary}`);
      for (const piece of pieces.slice(1)) {
        if (piece.startsWith("--")) break;
        const p = splitHead(piece.replace(/^\r\n/, ""));
        walkPart(headerMap(p.head), p.body.replace(/\r\n$/, ""));
      }
      return;
    }
    const b64 = /base64/i.test(headers["content-transfer-encoding"] || "");
    const bytes = b64 ? Buffer.from(body.replace(/\s+/g, ""), "base64") : Buffer.from(body, "utf8");
    const disposition = headers["content-disposition"] || "";
    const filename = param(disposition, "filename") || param(type, "name");
    const cid = (headers["content-id"] || "").replace(/^<|>$/g, "");
    if (filename || /^attachment/i.test(disposition) || (cid && !/^text\//i.test(type))) {
      out.files.push({ filename: filename || "attachment", mimeType: type.split(";")[0].trim().toLowerCase(), data: new Uint8Array(bytes), cid: cid || undefined, inline: /^inline/i.test(disposition) && !!cid });
    } else if (/^text\/html/i.test(type) && !out.html) out.html = bytes.toString("utf8");
    else if (/^text\/plain/i.test(type) && !out.text) out.text = bytes.toString("utf8");
  };
  walkPart(out.headers, top.body);
  return out;
}

export function toBase64Url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(s: string): string {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

// Fill {first_name}, {last_name}, {name}, {email} from the first recipient. Unknown
// variables ({action_item_1}) stay so the writer sees what is left to fill in.
export function fillVariables(html: string, to: Person | undefined): string {
  if (!to) return html;
  const full = displayName(to);
  const vars: Record<string, string> = {
    first_name: firstName(to),
    last_name: full.split(/\s+/).slice(1).join(" "),
    name: full,
    email: to.email,
  };
  return html.replace(/\{(first_name|last_name|name|email)\}/g, (_m, k: string) => vars[k] || `{${k}}`);
}
