import "server-only";
import { headers } from "next/headers";
import { safeFetch } from "./safefetch.ts";
import { OAuthError } from "./oauth.ts";
import { log } from "./log.ts";

// HTTP pieces shared by the OAuth routes (app/oauth/*, app/.well-known/*).

// The address clients reached us at: the production domain in production, the preview's own address on
// a preview, localhost in development. The issuer and resource have to match what the client used.
export function originOf(req: Request): string {
  const u = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host") || u.host;
  return `${proto || u.protocol.replace(":", "")}://${host}`;
}

export async function pageOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host") || "localhost:3400";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

// Metadata, registration, token and revocation are called by apps (some from a browser, like the MCP
// Inspector); none of them use cookies, so any origin may call them.
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "www-authenticate, mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store", pragma: "no-cache" } });

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export function oauthError(e: unknown): Response {
  if (e instanceof OAuthError) return json({ error: e.code, error_description: e.message }, e.status);
  log.error("oauth", e);
  return json({ error: "server_error", error_description: "Something went wrong" }, 500);
}

// Token and revocation bodies are form-encoded (RFC 6749); JSON is accepted too. A client_id in HTTP
// Basic auth counts the same as one in the body (public clients have no secret to check).
export async function formOf(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") || "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(b)) if (typeof v === "string") out[k] = v;
  } else {
    for (const [k, v] of new URLSearchParams(await req.text())) out[k] = v;
  }
  const basic = (req.headers.get("authorization") || "").match(/^Basic\s+(.+)$/i);
  if (basic && !out.client_id) {
    const id = Buffer.from(basic[1], "base64").toString("utf8").split(":")[0];
    if (id) out.client_id = decodeURIComponent(id);
  }
  return out;
}

// Client ID Metadata Documents: public https only (lib/safefetch.ts), JSON, small.
export async function fetchClientDocument(url: string): Promise<unknown> {
  const r = await safeFetch(url, { headers: { accept: "application/json" } });
  if (r.status !== 200 || r.html.length > 20_000) throw new Error("No client metadata document");
  return JSON.parse(r.html);
}
