import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";
import { disconnect, setDemoZoom, statusFor } from "@/lib/zoomconnect.ts";

// Connect Zoom (UI.24): whether a meeting can get a Zoom link now, whether there is a Connect Zoom
// button, and which Zoom account is connected. Never a token.
export async function GET() {
  try {
    return Response.json(await statusFor(await requireEmail()));
  } catch (e) {
    return apiError(e);
  }
}

// Disconnect: Zoom forgets the grant and the connection is deleted.
export async function DELETE() {
  try {
    const owner = await requireEmail();
    if (isDemo()) {
      setDemoZoom(false);
      return Response.json({ ok: true, demo: true });
    }
    const removed = await disconnect(owner);
    if (removed) await audit({ owner, actor: ownerActor(), action: "zoom.disconnect" });
    return Response.json({ ok: true, removed });
  } catch (e) {
    return apiError(e);
  }
}
