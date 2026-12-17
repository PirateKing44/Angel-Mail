import { redirectKind, registerClient } from "@/lib/oauth.ts";
import { log } from "@/lib/log.ts";
import { q } from "@/lib/db.ts";
import { CORS, json, oauthError, preflight } from "@/lib/oauthhttp.ts";
import { limited } from "@/lib/limiter.ts";
import { asSystem } from "@/lib/scope.ts";

// Dynamic client registration (RFC 7591), for apps that don't publish a client metadata document.
export async function POST(req: Request) {
  const slow = await limited("auth", req, undefined, CORS);
  if (slow) return slow;
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return json({ error: "invalid_client_metadata", error_description: "JSON body required" }, 400);
    const out = await asSystem("oauth client", () => registerClient(q, body));
    log.info("oauth register", { client: out.client_name || "unnamed", ...callbackSummary(body.redirect_uris) });
    return json(out, 201);
  } catch (e) {
    log.warn("oauth register refused", { reason: e instanceof Error ? e.message : "error" });
    return oauthError(e);
  }
}

export const OPTIONS = preflight;

// What a registration's callbacks were, without the addresses: kinds kept and schemes or hosts dropped.
function callbackSummary(uris: unknown) {
  const list = Array.isArray(uris) ? uris.map(String) : [];
  const where = (u: string) => {
    try {
      const x = new URL(u);
      return x.protocol === "https:" || x.protocol === "http:" ? x.hostname : x.protocol;
    } catch {
      return "malformed";
    }
  };
  return { kinds: list.map((u) => redirectKind(u) || "dropped").join(","), dropped: list.filter((u) => !redirectKind(u)).map(where).join(",") || undefined };
}
