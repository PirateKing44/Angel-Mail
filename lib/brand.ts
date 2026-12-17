// The product's name and the owner's, the one place both are read (roadmap N.1a, F.2; docs/OPEN-SOURCE-PLAN.md
// 3.2–3.3). Pure and shared with the client: page titles, the sign-in page, Settings, MCP and agent text
// all take APP_NAME from here. lib/config.ts resolves the rest of angel.config.ts and uses the
// same cleaning, so the server and the browser always agree on the name.
//
// Text written for agents (MCP instructions, tool descriptions, errors) carries markers that fill()
// replaces per request: {owner} the owner's name (their first name, or "the owner" when nothing is known),
// {Owner} the same at the start of a sentence, {app} the product's name. It refers back to the owner
// as they/them, so it reads right for anyone.
import file from "#config";

export const DEFAULT_APP_NAME = "Angel Mail";
// What agent text says when no name is set or known.
export const OWNER_FALLBACK = "the owner";

// A name as written in the config: spaces collapsed, 1–max characters; null otherwise.
export function cleanName(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s.length <= max ? s : null;
}

// The product's name: angel.config.ts app.name, else the default.
export const APP_NAME: string = cleanName(file?.app?.name, 60) ?? DEFAULT_APP_NAME;

// For identifiers that can't hold spaces (MCP serverInfo.name): "Angel Mail" → "angel-mail".
export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "mail";
}

// How agent text names the owner: owner.displayName from the config as written; otherwise the first
// name of the signed-in Google profile ("Jane Doe" → "Jane"); otherwise "the owner".
export function ownerLabel(configured: string | null | undefined, profileName: string | null | undefined): string {
  const set = cleanName(configured, 80);
  if (set) return set;
  const first = (profileName || "").replace(/\s+/g, " ").trim().split(" ")[0] || "";
  return first && !first.includes("@") ? first.slice(0, 80) : OWNER_FALLBACK;
}

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type Names = { owner: string; app: string };

// The markers in text written for agents, filled with this owner's name and the product's.
export function fill(text: string, n: Names): string {
  return text.replace(/\{(owner|Owner|app)\}/g, (_, k: string) => (k === "app" ? n.app : k === "Owner" ? capital(n.owner) : n.owner));
}

// fill() over every string in a value (a tool's description and input schema).
export function fillAll<T>(v: T, n: Names): T {
  if (typeof v === "string") return fill(v, n) as T;
  if (Array.isArray(v)) return v.map((x) => fillAll(x, n)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillAll(x, n)])) as T;
  return v;
}
