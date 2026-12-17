// mailto: links (RFC 6068) turned into what the composer opens with (roadmap UI.12). Pure and
// shared with the client: the web app reads `/?mailto=<link>` (what a browser that hands email
// links to Angel Mail opens, and what the Mac app loads when it is started by a link) and the
// Mac app's `sm-mailto` message. A link only ever fills the composer; nothing is sent from it.
// The iPhone app has the same rules in `ComposeDraft.mailto` (ComposeDraft.swift); keep the two in step.
import type { Person } from "./types.ts";

export type MailtoDraft = { to: Person[]; cc: Person[]; bcc: Person[]; subject: string; body: string };

// The query parameter the web app reads, and the address a browser is given for email links.
export const MAILTO_PARAM = "mailto";
export const handlerUrl = (origin: string) => `${origin.replace(/\/+$/, "")}/?${MAILTO_PARAM}=%s`;

// What a link may carry: a page can't fill the composer with an endless body or recipient list.
export const MAX_RECIPIENTS = 50;
export const MAX_SUBJECT = 500;
export const MAX_BODY = 20_000;
export const MAX_LINK = 64_000;

const EMAIL = /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$/;

// decodeURIComponent that keeps a malformed escape as it is instead of throwing. "+" stays "+":
// RFC 6068 writes a space as %20, and "+" is a real character in addresses (a+tag@example.com).
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/%([0-9a-f]{2})/gi, (m, h) => {
      try {
        return decodeURIComponent(`%${h}`);
      } catch {
        return m;
      }
    });
  }
}

// One recipient: "a@example.com", or "Name <a@example.com>" as some pages write it.
function person(raw: string): Person | null {
  const s = raw.trim();
  if (!s) return null;
  const angle = s.match(/^(.*?)<([^<>]+)>\s*$/);
  const email = (angle ? angle[2] : s).trim();
  if (!EMAIL.test(email)) return null;
  const name = angle ? angle[1].trim().replace(/^"(.*)"$/, "$1").trim() : "";
  return { name, email };
}

// A list of recipients, already decoded: split on commas (and semicolons, which some pages use).
function people(raw: string): Person[] {
  return raw.split(/[,;]/).map(person).filter((p): p is Person => !!p);
}

/** Reads a mailto: link, or null when it isn't one. Unknown fields (attach, in-reply-to …) are ignored. */
export function parseMailto(link: string): MailtoDraft | null {
  const raw = (link || "").trim();
  if (!/^mailto:/i.test(raw) || raw.length > MAX_LINK) return null;
  const rest = raw.slice("mailto:".length);
  const q = rest.indexOf("?");
  const path = q < 0 ? rest : rest.slice(0, q);
  const query = q < 0 ? "" : rest.slice(q + 1);
  const draft: MailtoDraft = { to: people(decode(path)), cc: [], bcc: [], subject: "", body: "" };
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = decode(eq < 0 ? part : part.slice(0, eq)).toLowerCase();
    const value = eq < 0 ? "" : decode(part.slice(eq + 1));
    if (key === "to") draft.to.push(...people(value));
    else if (key === "cc") draft.cc.push(...people(value));
    else if (key === "bcc") draft.bcc.push(...people(value));
    else if (key === "subject" && !draft.subject) draft.subject = value.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_SUBJECT);
    else if (key === "body" && !draft.body) draft.body = value.replace(/\r\n?/g, "\n").slice(0, MAX_BODY);
  }
  // Each address once, To before Cc before Bcc, and no more than the limit in all.
  const seen = new Set<string>();
  let room = MAX_RECIPIENTS;
  const keep = (list: Person[]) =>
    list.filter((p) => {
      const k = p.email.toLowerCase();
      if (seen.has(k) || room <= 0) return false;
      seen.add(k);
      room--;
      return true;
    });
  draft.to = keep(draft.to);
  draft.cc = keep(draft.cc);
  draft.bcc = keep(draft.bcc);
  return draft;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The body as the composer's HTML: text only, each line its own. */
export function bodyHtml(body: string): string {
  if (!body) return "";
  return body
    .split("\n")
    .map((line) => `<div>${line ? escapeHtml(line) : "<br>"}</div>`)
    .join("");
}

/** The link carried by `/?mailto=…`: a browser hands it over percent-encoded once, which URLSearchParams undoes. */
export function mailtoFromParam(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim();
  if (/^mailto:/i.test(v)) return v;
  // Encoded twice by some browsers: "mailto%3A…".
  const once = decode(v);
  return /^mailto:/i.test(once) ? once : null;
}
