import { userInfo } from "@/lib/oauth.ts";
import { tokenOwner } from "@/lib/tokens.ts";
import { CORS, json, preflight } from "@/lib/oauthhttp.ts";
import { limited } from "@/lib/limiter.ts";

// OpenID Connect UserInfo (roadmap PL.1): who an access token signed in as, nothing else. ChatGPT reads
// it to match a connection to a workspace's domain. Only a sign-in's own access token (sma_), never a
// pasted token or a worker's; a connection switched off in AI connections gets 403, like /mcp.
async function answer(req: Request) {
  const slow = await limited("auth", req, undefined, CORS);
  if (slow) return slow;
  const bearer = (req.headers.get("authorization") || "").match(/^Bearer\s+(\S+)$/i)?.[1] || "";
  const who = bearer.startsWith("sma_") ? await tokenOwner(bearer) : null;
  const refuse = (status: number, error: string) =>
    new Response(null, { status, headers: { ...CORS, "www-authenticate": `Bearer error="${error}"`, "cache-control": "no-store" } });
  if (!who) return refuse(401, "invalid_token");
  if (who.paused) return refuse(403, "insufficient_scope");
  return json(userInfo(who.owner));
}

export const GET = answer;
export const POST = answer;
export const OPTIONS = preflight;
