import { protectedResourceMetadata } from "@/lib/oauth.ts";
import { json, originOf, preflight } from "@/lib/oauthhttp.ts";

// RFC 9728, at /.well-known/oauth-protected-resource and …/mcp: where /mcp's tokens come from.
export function GET(req: Request) {
  return json(protectedResourceMetadata(originOf(req)));
}

export const OPTIONS = preflight;
