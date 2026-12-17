import { OAuthError, exchangeCode, grantFor, refreshTokens } from "@/lib/oauth.ts";
import { asSystem, withAccount } from "@/lib/scope.ts";
import { q } from "@/lib/db.ts";
import { ownerAllowed } from "@/lib/auth.ts";
import { CORS, formOf, json, oauthError, originOf, preflight } from "@/lib/oauthhttp.ts";
import { limited } from "@/lib/limiter.ts";
import { log } from "@/lib/log.ts";

export async function POST(req: Request) {
  const slow = await limited("auth", req, undefined, CORS);
  if (slow) return slow;
  let grant = "";
  try {
    const f = await formOf(req);
    grant = f.grant_type || "none";
    // The connection is made or refreshed in the account of the code's or token's owner (lib/scope.ts).
    const who = await asSystem("oauth grant", () => grantFor(q, f));
    // A removed user's sign-ins end here: no new tokens from an old code or refresh token (C18).
    if (who && !(await asSystem("oauth grant", () => ownerAllowed(who.owner)))) throw new OAuthError("invalid_grant", "This user was removed from the server");
    const account = who?.account;
    const inScope = <T,>(fn: () => Promise<T>) => (account ? withAccount(account, fn) : asSystem("oauth grant", fn));
    if (f.grant_type === "authorization_code") {
      const out = await inScope(() => exchangeCode(q, f, originOf(req)));
      log.info("oauth token", { grant, scope: out.scope });
      return json(out);
    }
    if (f.grant_type === "refresh_token") return json(await inScope(() => refreshTokens(q, f)));
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  } catch (e) {
    log.warn("oauth token refused", { grant, error: e instanceof OAuthError ? e.code : "server_error", reason: e instanceof OAuthError ? e.message : undefined });
    return oauthError(e);
  }
}

export const OPTIONS = preflight;
