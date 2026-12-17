import { cookies } from "next/headers";
import { SESSION_COOKIE, currentEmail } from "@/lib/auth.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";

export async function POST() {
  const owner = await currentEmail().catch(() => null);
  if (owner) await audit({ owner, actor: ownerActor(), action: "signout" });
  (await cookies()).delete(SESSION_COOKIE);
  return Response.json({ ok: true });
}
