import "server-only";
import { audit, ownerActor } from "./auditlog.ts";
import { cookies } from "next/headers";
import { OWNER_COOKIE, SESSION_COOKIE, signSession } from "./auth.ts";
import { q } from "./db.ts";
import { asSystem } from "./scope.ts";
import { joinAccount } from "./tenants.ts";

// Sets the signed-in cookies for `email` in whichever browser or app makes this request.
// The owner joins their account first (lib/tenants.ts: the one account, or theirs in multi mode).
export async function startSession(email: string, via: "web" | "app" = "web"): Promise<void> {
  await joinAccount(email);
  await audit({ owner: email, actor: ownerActor(), action: "signin", details: { via } });
  const jar = await cookies();
  const secure = process.env.NODE_ENV === "production";
  jar.set(SESSION_COOKIE, await signSession(email), { httpOnly: true, sameSite: "lax", secure, maxAge: 60 * 60 * 24 * 30, path: "/" });
  // SameSite=None so tracker and click requests still carry it when an email is viewed elsewhere in
  // this browser; those opens and clicks are yours and are not counted.
  jar.set(OWNER_COOKIE, "1", { httpOnly: true, sameSite: secure ? "none" : "lax", secure, maxAge: 60 * 60 * 24 * 365, path: "/" });
}

// Marks a one-time code used; false if it was used before.
export async function useNonce(nonce: string): Promise<boolean> {
  if (!nonce) return false;
  const rows = await asSystem("nonce", () => q("insert into used_nonces (nonce) values ($1) on conflict do nothing returning nonce", [nonce]));
  return rows.length > 0;
}
