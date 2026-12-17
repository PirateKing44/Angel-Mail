// Recipient suggestions: who the owner can pick while typing in To, Cc, Bcc (and a meeting's guests).
// Pure, shared by the server (`app/api/contacts`) and the client (`components/GuestInput.tsx`).
//
// Like Gmail: the people come from the owner's own mail (the mailbox study's
// `sender_habits`, plus whoever is in the conversations on screen), ranked by how much the owner
// writes with them and how recently; typing matches the start of any word of the name or address,
// and the list shows the best few with the typed part in bold.
import type { Facts } from "./habits.ts";
import type { Person } from "./types.ts";

export type Contact = Person & { score: number };

export const SUGGEST_MAX = 6; // rows in the list
export const CONTACTS_MAX = 3000; // sent to the client per inbox

const DAY = 86400_000;
// Addresses that send but are never written to: kept out unless the owner has written to them.
const AUTOMATED =
  /(^|[+._-])(no-?reply|do-?not-?reply|donotreply)([+._-]|$)|^(notifications?|notify|alerts?|mailer-daemon|postmaster|bounces?|newsletters?|news|updates|marketing|digest|receipts?|orders?)([+._-]|$)/i;

// One study row as a contact, or null when nobody would write to it (lists, no-reply senders).
export function contactFromFacts(f: Facts, now: number): Contact | null {
  const email = f.email.trim().toLowerCase();
  if (!email.includes("@")) return null;
  const wrote = f.sentTo > 0 || f.repliedThreads > 0;
  if (!wrote && (f.listId || f.unsubscribable || AUTOMATED.test(email.split("@")[0]))) return null;
  // Writing to someone counts most, then answering them, then reading what they send.
  const together = f.sentTo * 5 + f.repliedThreads * 4 + f.starredThreads * 2 + f.opened + f.threads * 0.5;
  const recent = f.lastAt ? Math.exp(-Math.max(0, now - f.lastAt) / (30 * DAY)) : 0;
  const score = Math.log1p(together) + recent * 1.5 + (wrote ? 2 : 0);
  return { name: cleanName(f.name, email), email, score: Math.round(score * 1000) / 1000 };
}

export function contactsFromHabits(facts: Facts[], now: number, max = CONTACTS_MAX): Contact[] {
  return facts
    .map((f) => contactFromFacts(f, now))
    .filter((c): c is Contact => !!c)
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
}

// A display name worth showing: not the address itself, no surrounding quotes.
function cleanName(name: string, email: string): string {
  const n = (name || "").trim().replace(/^["']+|["']+$/g, "").trim();
  return n.toLowerCase() === email ? "" : n;
}

// One list from several (the study's, the conversations on screen): one row per address, the best
// name and the highest score. `score` defaults to 0 for people without one.
export function mergeContacts(...lists: (Person & { score?: number })[][]): Contact[] {
  const out = new Map<string, Contact>();
  for (const list of lists)
    for (const p of list) {
      const email = (p.email || "").trim().toLowerCase();
      if (!email.includes("@")) continue;
      const name = cleanName(p.name, email);
      const had = out.get(email);
      if (!had) out.set(email, { name, email, score: p.score ?? 0 });
      else {
        if (!had.name || (name && name.length > had.name.length && name.toLowerCase().startsWith(had.name.toLowerCase()))) had.name = name || had.name;
        had.score = Math.max(had.score, p.score ?? 0);
      }
    }
  return [...out.values()];
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tokensOf = (q: string) => q.trim().toLowerCase().split(/[\s,;<>"]+/).filter(Boolean);

// 0: the name or the address starts with what was typed; 1: every typed word starts some word of the
// name or address ("smi" → "Jo Smith", "acme" → jo@acme.com); -1: no match.
export function matchTier(p: Person, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return -1;
  const email = p.email.toLowerCase();
  const name = (p.name || "").toLowerCase();
  if (email.startsWith(q) || (name && name.startsWith(q))) return 0;
  const parts = [...words(name), ...words(email)];
  const tokens = tokensOf(q).flatMap((t) => (t.includes("@") || t.includes(".") ? [t] : words(t)));
  if (!tokens.length) return -1;
  const fits = (t: string) => parts.some((w) => w.startsWith(t)) || (/[@.]/.test(t) && email.includes(t));
  return tokens.every(fits) ? 1 : -1;
}

// The rows to show for what's typed: matches first by how they match, then by score; never anyone in
// `skip` (already a recipient in this field).
export function matchContacts<T extends Person & { score?: number }>(people: T[], query: string, skip: Set<string> = new Set(), max = SUGGEST_MAX): T[] {
  if (!query.trim()) return [];
  const seen = new Set<string>();
  return people
    .map((p) => ({ p, tier: skip.has(p.email.toLowerCase()) ? -1 : matchTier(p, query) }))
    .filter(({ p, tier }) => {
      const k = p.email.toLowerCase();
      if (tier < 0 || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.tier - b.tier || (b.p.score ?? 0) - (a.p.score ?? 0))
    .slice(0, max)
    .map(({ p }) => p);
}

// `text` cut into pieces with the typed words marked where they start a word, for the bold part.
export function highlight(text: string, query: string): { text: string; hit: boolean }[] {
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  const q = query.trim().toLowerCase();
  const mark = (at: number, len: number) => {
    for (let i = at; i < at + len && i < text.length; i++) marks[i] = true;
  };
  if (q && lower.startsWith(q)) mark(0, q.length);
  else
    for (const t of tokensOf(q).flatMap((t) => (/[@.]/.test(t) ? [t] : words(t)))) {
      for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + 1)) {
        if (i === 0 || !/[\p{L}\p{N}]/u.test(lower[i - 1]) || /[@.]/.test(t)) {
          mark(i, t.length);
          break;
        }
      }
    }
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else out.push({ text: text[i], hit: marks[i] });
  }
  return out;
}
