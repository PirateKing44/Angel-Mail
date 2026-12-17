// Adding an inbox from the Mac or iPhone app (SEC.2, security audit C1). The app's session can't come
// along to the system browser, so the browser carries a link ticket instead, and anyone could send a
// ticket of their own in a link. So Google's answer isn't linked where the browser lands: the callback
// seals it (the owner the ticket named, the inbox, Google's tokens) into a code that goes back to the
// app through sterlingmail://linked, and the inbox is linked only when a session of that same owner
// hands the code back (app/api/auth/link-confirm). A code someone else's sign-in made lands in their
// browser, never in the owner's app. Pure, tested in test/linkconfirm.test.ts.
import { decrypt, encrypt, type Keyring } from "./crypt.ts";
import { LINK_CODE_PREFIX, isLinkCode } from "./linkcode.ts";

export const LINK_CODE_MS = 10 * 60_000;
const PURPOSE = "link-confirm";

export type LinkTokens = { access_token: string; expires_in: number; refresh_token?: string };
export type LinkGrant = { owner: string; inbox: string; name: string; tokens: LinkTokens; nonce: string; exp: number };

export function makeLinkCode(g: Omit<LinkGrant, "exp">, now = Date.now(), ring?: Keyring): string {
  const t = g.tokens;
  const tokens: LinkTokens = { access_token: t.access_token, expires_in: t.expires_in, ...(t.refresh_token ? { refresh_token: t.refresh_token } : {}) };
  const body = { p: PURPOSE, owner: g.owner.toLowerCase(), inbox: g.inbox.toLowerCase(), name: g.name, tokens, nonce: g.nonce, exp: now + LINK_CODE_MS };
  return LINK_CODE_PREFIX + encrypt(JSON.stringify(body), ring);
}

// The grant in a code, only for the owner it was made for and only before it expires.
export function openLinkCode(code: string, owner: string, now = Date.now(), ring?: Keyring): LinkGrant | null {
  if (!isLinkCode(code) || code.length > 8_000) return null;
  try {
    const g = JSON.parse(decrypt(code.slice(LINK_CODE_PREFIX.length), ring)) as Partial<LinkGrant> & { p?: string };
    if (g.p !== PURPOSE || typeof g.exp !== "number" || g.exp < now) return null;
    if (!g.owner || g.owner !== owner.trim().toLowerCase() || !g.inbox || !g.nonce || !g.tokens?.access_token) return null;
    return { owner: g.owner, inbox: g.inbox, name: String(g.name || ""), tokens: g.tokens, nonce: g.nonce, exp: g.exp };
  } catch {
    return null;
  }
}
