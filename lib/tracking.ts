// Open tracking: a 1x1 image unique to each sent message. Pure functions only, so the
// classifier and pixel handling are unit-tested without a server.

export type Device = "desktop" | "mobile" | "tablet" | "unknown";
export type OpenClass = { device: Device; client: string; ignore: boolean };

const SCANNERS = /(barracuda|mimecast|proofpoint|symantec|messagelabs|forcepoint|trendmicro|bot|crawler|spider|curl|wget|python-requests|go-http-client|headlesschrome)/i;

export function classifyOpen(ua: string): OpenClass {
  const s = ua || "";
  if (SCANNERS.test(s)) return { device: "unknown", client: "Security scanner", ignore: true };

  // Webmail image proxies fetch on the reader's behalf and hide the device.
  if (/GoogleImageProxy/i.test(s)) return { device: "unknown", client: "Gmail", ignore: false };
  if (/YahooMailProxy/i.test(s)) return { device: "unknown", client: "Yahoo Mail", ignore: false };
  // Apple Mail Privacy Protection preloads images with a bare UA, often before a human reads.
  if (s.trim() === "Mozilla/5.0") return { device: "unknown", client: "Apple Mail (Privacy Protection)", ignore: false };

  const outlook = /Microsoft Outlook|ms-office|MSOffice|Outlook-iOS|Outlook-Android/i.test(s);
  const client = outlook
    ? "Outlook"
    : /Thunderbird/i.test(s)
      ? "Thunderbird"
      : /(Chrome|Firefox|Safari|Edg)\//.test(s)
        ? "Browser"
        : /AppleWebKit/.test(s)
          ? "Apple Mail"
          : "Email app";

  if (/iPad|Tablet/i.test(s) || (/Android/i.test(s) && !/Mobile/i.test(s))) return { device: "tablet", client, ignore: false };
  if (/iPhone|iPod|Android|Mobile|Outlook-iOS|Outlook-Android/i.test(s)) return { device: "mobile", client, ignore: false };
  if (/Macintosh|Windows|X11|Linux|CrOS|Microsoft Outlook|ms-office/i.test(s)) return { device: "desktop", client, ignore: false };
  return { device: "unknown", client, ignore: false };
}

export function pixelUrl(appUrl: string, trackedId: string): string {
  return `${appUrl.replace(/\/$/, "")}/t/${trackedId}.gif`;
}

// A real 1x1 transparent image after the new text, before the signature and quote. It is not
// hidden with display:none: apps that load images lazily (some mail apps, on their default "Show all
// images" setting) never fetch an image that cannot be seen, so a hidden tracker missed those
// opens (found 2026-10-14). Readers who choose to block trackers still block it.
export function pixelBlock(url: string): string {
  return `<img src="${url}" width="1" height="1" alt="" style="width:1px;height:1px;border:0;margin:0;padding:0;display:inline-block" />`;
}

export function injectPixel(html: string, url: string): string {
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${pixelBlock(url)}</body>`) : `${html}${pixelBlock(url)}`;
}

// Remove our own pixels before showing a message, so viewing sent mail never logs an open.
export function stripPixels(html: string): string {
  return html
    // A tag can't run past the next '<', so an email full of unclosed <img can't make this slow (SEC.2).
    .replace(/<div style="display:none[^"<>]*">\s*<img\b[^<>]*\/t\/[A-Za-z0-9_-]{8,}\.gif[^<>]*>\s*<\/div>/gi, "")
    .replace(/<img\b[^<>]*\/t\/[A-Za-z0-9_-]{8,}\.gif[^<>]*>/gi, "");
}

// ---------- Link clicks ----------
// Each http(s) link in the new text is sent through /c/<trackedId>/<index>, which records the click
// and forwards to the link stored for that index. Only links the owner sent can be reached, so the
// route cannot be used as an open redirect. mailto:, tel: and in-page links are left alone.

// Whole anchors, so the visible text can be checked as well as the href.
const ANCHOR = /<a\b([^>]*?)\bhref\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi;

function decodeHref(h: string): string {
  return h.replace(/&amp;/g, "&").trim();
}

// Link text that reads as a web address ("https://x.com", "www.x.com", "x.com/plan").
function looksLikeUrl(text: string): boolean {
  const t = text.replace(/<[^<>]+>/g, "").replace(/&nbsp;/g, " ").trim();
  return /^(https?:\/\/|www\.)/i.test(t) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t);
}

function trackable(url: string, text: string, baseUrl: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  // A link that shows one web address but goes to another is a classic phishing signal; spam
  // filters sent test 5 to spam for it (2026-10-14). Such links are left untracked.
  if (looksLikeUrl(text)) return false;
  try {
    const u = new URL(url);
    const base = new URL(baseUrl);
    return !(u.host === base.host && /^\/(t|c)\//.test(u.pathname));
  } catch {
    return false;
  }
}

// Turns web addresses typed or pasted as plain text into real links, so they can be tracked and
// are clickable everywhere. Text already inside a link, and tag attributes, are left alone.
const BARE_URL = /\b(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+\.[^\s<>"']+)/gi;

export function linkify(html: string): string {
  let inAnchor = 0;
  return html
    .split(/(<[^>]+>)/)
    .map((part) => {
      if (part.startsWith("<")) {
        if (/^<a\b/i.test(part)) inAnchor++;
        else if (/^<\/a>/i.test(part)) inAnchor = Math.max(0, inAnchor - 1);
        return part;
      }
      if (inAnchor) return part;
      return part.replace(BARE_URL, (m) => {
        // Keep trailing punctuation out of the link ("see https://x.com.").
        const trail = m.match(/[.,;:!?)\]]+$/)?.[0] || "";
        const url = trail ? m.slice(0, -trail.length) : m;
        const href = url.startsWith("www.") ? `https://${url}` : url;
        return `<a href="${href}">${url}</a>${trail}`;
      });
    })
    .join("");
}

// The links a send will track, in order of appearance (one entry per occurrence).
export function extractLinks(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(ANCHOR)) {
    const url = decodeHref(m[3]);
    if (trackable(url, m[5], baseUrl)) out.push(url);
  }
  return out;
}

export function clickUrl(baseUrl: string, trackedId: string, index: number): string {
  return `${baseUrl.replace(/\/$/, "")}/c/${trackedId}/${index}`;
}

// Rewrites the same links extractLinks found, in the same order, for one recipient's copy.
export function rewriteLinks(html: string, baseUrl: string, trackedId: string): string {
  let i = 0;
  return html.replace(ANCHOR, (whole, pre: string, q: string, href: string, post: string, text: string) => {
    if (!trackable(decodeHref(href), text, baseUrl)) return whole;
    return `<a${pre}href=${q}${clickUrl(baseUrl, trackedId, i++)}${q}${post}>${text}</a>`;
  });
}

// Opens this soon after sending are almost always the sender's own client or a proxy warm-up.
export const SEND_GRACE_MS = 10_000;

export const PIXEL_GIF = Uint8Array.from(
  atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
  (c) => c.charCodeAt(0),
);
