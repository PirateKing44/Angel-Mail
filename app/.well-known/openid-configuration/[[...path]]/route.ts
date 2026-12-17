import { openidConfiguration } from "@/lib/oauth.ts";
import { json, originOf, preflight } from "@/lib/oauthhttp.ts";

// Some MCP clients look for OpenID Connect discovery before (or instead of) RFC 8414 (the MCP
// authorization spec lets them try both). The same metadata plus the UserInfo endpoint: no ID tokens.
export function GET(req: Request) {
  return json(openidConfiguration(originOf(req)));
}

export const OPTIONS = preflight;
