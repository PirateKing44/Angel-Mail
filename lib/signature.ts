// Signatures. Sterling Mail keeps its own signature and sends it as a <div class="gmail_signature">
// after the new text and before the quoted thread, where Gmail puts one. Pure, so it is unit-tested.

const SIG_OPEN = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_signature\b[^"']*["'][^>]*>/i;

export function hasSignature(html: string): boolean {
  return SIG_OPEN.test(html);
}

// The inside of the first signature block that comes before any quoted thread, or "".
export function extractSignature(html: string): string {
  const quoteAt = html.search(/gmail_quote|gmail_extra/i);
  const m = SIG_OPEN.exec(html);
  if (!m || (quoteAt >= 0 && m.index > quoteAt)) return "";
  const start = m.index + m[0].length;
  const tags = /<(\/?)div\b[^>]*>/gi;
  tags.lastIndex = start;
  let depth = 1;
  for (let t = tags.exec(html); t; t = tags.exec(html)) {
    depth += t[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, t.index).trim();
  }
  return "";
}

export type SignatureSource = "saved" | "sent" | "gmail" | "none";
export type InboxSignature = { html: string; source: SignatureSource };

// Signature HTML kept for sending and shown in the editor: formatting, links and images stay;
// anything that runs or loads a page (scripts, frames, forms, event handlers, javascript: links)
// goes. Signatures come from your own sent mail or your own typing, so this is a safety net.
export function cleanSignature(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|form|textarea|select|button|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(script|style|iframe|object|embed|form|input|textarea|select|button|template|svg|math|meta|link|base|frame|frameset)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(href|src|action|formaction|xlink:href)\s*=\s*("\s*(?:javascript|vbscript|data(?!:image\/))[^"]*"|'\s*(?:javascript|vbscript|data(?!:image\/))[^']*'|(?:javascript|vbscript|data(?!:image\/))[^\s>]*)/gi, "")
    .trim();
}

// What goes into the email: one blank line (whether the text ends in a block or not), then the
// signature block.
export function signatureBlock(sig: string): string {
  return sig.trim() ? `<div><br></div><div class="gmail_signature">${sig.trim()}</div>` : "";
}
