// Auto labels for the list and the conversation header, shown as coloured chips. No AI: this
// reads what Gmail already knows: its own category tabs, then mailing-list headers.

export type AutoLabel = "marketing" | "social" | "forums" | "news";

export function autoLabel(gmailLabels: Iterable<string>, listHeaders: boolean): AutoLabel | undefined {
  const l = new Set(gmailLabels);
  if (l.has("SENT") && !l.has("INBOX")) return undefined;
  if (l.has("CATEGORY_PROMOTIONS")) return "marketing";
  if (l.has("CATEGORY_SOCIAL")) return "social";
  if (l.has("CATEGORY_FORUMS")) return "forums";
  if (listHeaders) return "news";
  return undefined;
}
