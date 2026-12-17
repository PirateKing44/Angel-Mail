import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { unlinkAccount } from "@/lib/accounts.ts";

// DELETE ?email=… removes a linked inbox from this owner's switcher (the inbox itself is untouched).
export async function DELETE(req: Request) {
  try {
    if (isDemo()) return Response.json({ ok: true });
    const owner = await requireEmail();
    const email = (new URL(req.url).searchParams.get("email") || "").toLowerCase();
    if (!email || email === owner) return Response.json({ error: "Pick a linked inbox" }, { status: 400 });
    await unlinkAccount(owner, email);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
