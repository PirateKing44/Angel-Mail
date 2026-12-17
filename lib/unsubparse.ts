// Where a sender says you can unsubscribe, read from the email itself. Pure, so it is unit-tested.
//
// List-Unsubscribe (RFC 2369) lists <https:…> and/or <mailto:…> targets. With
// List-Unsubscribe-Post: List-Unsubscribe=One-Click (RFC 8058) the https target unsubscribes on a
// single POST, which Gmail and Yahoo have required of bulk senders since 2024.

import { dropBlocks, stripTags } from "./mime.ts";

export type UnsubOptions = {
  oneClick: string; // https URL that accepts the RFC 8058 POST
  mailto: { to: string; subject: string; body: string } | null;
  links: string[]; // https pages, from the header first, then the email body
};

export function parseListUnsubscribe(header: string, post: string): Pick<UnsubOptions, "oneClick" | "mailto"> & { https: string[] } {
  const targets = [...header.matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  const https = targets.filter((t) => /^https:\/\//i.test(t));
  const mail = targets.find((t) => /^mailto:/i.test(t));
  let mailto: UnsubOptions["mailto"] = null;
  if (mail) {
    const [addr, query = ""] = mail.slice(7).split("?");
    const q = new URLSearchParams(query);
    const to = decodeURIComponent(addr).trim();
    if (/^[^\s@]+@[^\s@]+$/.test(to)) mailto = { to, subject: q.get("subject") || "unsubscribe", body: q.get("body") || "unsubscribe" };
  }
  const oneClick = /List-Unsubscribe\s*=\s*One-Click/i.test(post) ? https[0] || "" : "";
  return { oneClick, mailto, https };
}

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#x3D;/gi, "=").replace(/&#61;/g, "=").replace(/&quot;/g, '"');

// Every <a … href=…>text</a> in a sender's body, found by position (SEC.2: the lazy regex this replaces,
// /<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, grew faster than quadratic on unclosed
// links). A tag can't run past the next '<'.
function anchors(html: string): { href: string; text: string }[] {
  const lower = html.toLowerCase();
  const open = /<a\b[^<>]*>/gi;
  const found: { href: string; text: string }[] = [];
  let at = 0;
  for (;;) {
    open.lastIndex = at;
    const m = open.exec(html);
    if (!m) break;
    at = m.index + m[0].length;
    const href = /href\s*=\s*(["'])(.*?)\1/i.exec(m[0]);
    if (!href) continue;
    const close = lower.indexOf("</a>", at);
    if (close < 0) break;
    found.push({ href: href[2], text: html.slice(at, close) });
    at = close + 4;
  }
  return found;
}

// Links in the body whose text or address says unsubscribe / opt out / manage preferences, most
// specific first. Only https pages: anything else is not something we would open.
export function bodyUnsubscribeLinks(html: string): string[] {
  const found: { url: string; score: number }[] = [];
  for (const m of anchors(html)) {
    const url = decode(m.href.trim());
    if (!/^https:\/\//i.test(url)) continue;
    const text = stripTags(m.text, " ").replace(/\s+/g, " ").trim().toLowerCase();
    const where = `${text} ${url.toLowerCase()}`;
    const score = /unsubscribe|unsub\b/.test(text) ? 3 : /opt[\s-]?out/.test(where) ? 2 : /unsubscribe|unsub/.test(url.toLowerCase()) ? 2 : /(email|subscription|communication) preferences|manage (your )?(email|subscriptions)/.test(where) ? 1 : 0;
    if (score) found.push({ url, score });
  }
  return [...new Set(found.sort((a, b) => b.score - a.score).map((f) => f.url))];
}

// What an unsubscribe page says after we load it. "done" only when it plainly confirms.
export function readUnsubPage(html: string): "done" | "needs_click" | "unclear" {
  const text = stripTags(dropBlocks(dropBlocks(html, "script", " "), "style", " "), " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const confirmed =
    /(you('| ha)ve|you are|you're|has been|have been|successfully|now)\s+(been\s+)?(unsubscribed|removed|opted out)|unsubscribe(d)? successful|no longer (receive|be receiving|get)|won't (receive|get|hear)|will not (receive|get)|been removed from/.test(
      text,
    );
  if (confirmed) return "done";
  const asks = /<form\b/i.test(html) || /<button\b/i.test(html) || /confirm|click (here|below|the button)|are you sure|select|preferences/.test(text);
  return asks ? "needs_click" : "unclear";
}

// Swipe right (phone layout, and the iPhone app's ThreadSummary.canUnsubscribe) works on any
// conversation with mail from someone else, as ⌘D does on the Mac (the owner's call, 2026-10-27: "it needs to
// stay locked in"). The List-Unsubscribe header alone left most marketing mail without a swipe;
// lib/unsubscribe.ts falls back to the unsubscribe link in the body and records "none" when there
// is nothing at all.
export function canUnsubscribe(t: { draftId?: string; participants: { name: string }[] }): boolean {
  return !t.draftId && t.participants.some((p) => p.name !== "me");
}
