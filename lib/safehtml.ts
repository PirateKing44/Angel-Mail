// Email HTML made safe to put into the app's own page (the composer's editable body), shared with the
// client and tested in test/safehtml.test.ts.
//
// A reopened draft holds the email it answers (its quote is the sender's HTML), an agent's draft can
// be HTML the agent wrote, and Draft for me and snippets insert HTML too. The message view shows mail
// in a frame with scripts off; the composer edits it in the page itself, so anything that can run code
// is taken out first: scripts, on… handlers, javascript: and other script links, frames, objects and
// forms. Everything that makes up the look stays: text, fonts, colours, inline styles and <style>,
// tables and their old layout attributes, links, pictures (cid:, data: and our attachment route),
// classes and data-* attributes (data-sm-cid marks the composer's own pictures).
//
// Done by DOMPurify on the browser's own parser, never by regex (cleanSignature in lib/signature.ts
// shows how regex cleaning gets bypassed).

import createDOMPurify, { type Config, type WindowLike } from "dompurify";

export const SAFE_HTML_CONFIG: Config = {
  // HTML only: inline SVG and MathML are where parser tricks live, and mail clients drop them anyway.
  USE_PROFILES: { html: true },
  // Mail clients don't run forms either; a form in the composer could only be a trap.
  FORBID_TAGS: ["form", "input", "button", "textarea", "select", "option", "iframe", "frame", "frameset", "object", "embed", "base", "meta", "link"],
  ADD_ATTR: ["target"],
  // Keeps a <style> at the very start (common in email bodies) instead of dropping it with the head.
  FORCE_BODY: true,
};

export type HtmlCleaner = (html: string) => string;

// A cleaner over a given window: the browser's in the app, jsdom's in the tests.
export function htmlCleaner(win: WindowLike): HtmlCleaner {
  const purify = createDOMPurify(win);
  return (html) => (html ? String(purify.sanitize(html, SAFE_HTML_CONFIG)) : "");
}

let inBrowser: HtmlCleaner | null = null;

// In the browser: the cleaned HTML. Outside one there is nothing to parse with, so it gives back
// nothing rather than HTML it couldn't check.
export function safeHtml(html: string): string {
  if (typeof window === "undefined") return "";
  inBrowser ??= htmlCleaner(window);
  return inBrowser(html);
}
