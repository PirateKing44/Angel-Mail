import { revokeToken } from "@/lib/oauth.ts";
import { q } from "@/lib/db.ts";
import { CORS, formOf, json, oauthError, preflight } from "@/lib/oauthhttp.ts";
import { limited } from "@/lib/limiter.ts";
import { asSystem } from "@/lib/scope.ts";

// RFC 7009 (`codex mcp logout`, disconnecting in Claude): ends the connection. Always 200.
export async function POST(req: Request) {
  const slow = await limited("auth", req, undefined, CORS);
  if (slow) return slow;
  try {
    const token = (await formOf(req)).token || "";
    // Found by its hash, across accounts.
    await asSystem("oauth revoke", () => revokeToken(q, token));
    return json({});
  } catch (e) {
    return oauthError(e);
  }
}

export const OPTIONS = preflight;
