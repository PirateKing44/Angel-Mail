import { authorizationServerMetadata } from "@/lib/oauth.ts";
import { json, originOf, preflight } from "@/lib/oauthhttp.ts";

// RFC 8414: Sterling Mail is its own authorization server (the owner signs in with Google as usual).
export function GET(req: Request) {
  return json(authorizationServerMetadata(originOf(req)));
}

export const OPTIONS = preflight;
