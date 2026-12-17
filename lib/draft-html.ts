// Email quotes may contain their own complete HTML document. Flatten document wrappers
// without cutting away the new reply before a quoted <body>, or text after its </body>.
export function draftBodyHtml(html: string, text = ""): string {
  const fragment = html
    .replace(/<!doctype\b[^>]*>/gi, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, "")
    .replace(/<\/?(?:html|body)\b[^>]*>/gi, "");
  return fragment || text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
}
