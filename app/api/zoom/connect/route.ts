import { cookies } from "next/headers";
import { apiError, isDemo, requireEmail, signPurpose } from "@/lib/auth.ts";
import { limited } from "@/lib/limiter.ts";
import { newId } from "@/lib/store.ts";
import { authorizeUrl, nonceFor } from "@/lib/zoomauth.ts";
import { oauthApp } from "@/lib/zoomconnect.ts";

// Connect Zoom (UI.24). The state carries the signed-in owner and a one-time nonce, signed by the
// server (15 minutes, spent by the callback).
async function start(owner: string, from: "web" | "app") {
  const app = oauthApp();
  if (!app) return null;
  const nonce = nonceFor(from, newId(16));
  return { url: authorizeUrl(app, await signPurpose("zoom", owner, "15m", nonce)), nonce };
}

// A browser tab (a popup from the meeting panel or Settings): the nonce also goes in a cookie, so
// only this browser can finish it, then on to Zoom.
export async function GET(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  try {
    const owner = await requireEmail();
    if (isDemo()) return Response.redirect(new URL("/api/zoom/callback?demo=1", req.url));
    const s = await start(owner, "web");
    if (!s) return new Response("Zoom isn't set up on this server.", { status: 404 });
    (await cookies()).set("sm_zoom_nonce", s.nonce, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 900, path: "/api/zoom" });
    return Response.redirect(s.url);
  } catch (e) {
    return apiError(e);
  }
}

// The Mac app: its sign-in pages open in the system browser, which has no session of ours, so it asks
// for Zoom's address here and the page sends it out (desktop/main.mjs opens outside links there).
export async function POST(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  try {
    const owner = await requireEmail();
    if (isDemo()) return Response.json({ demo: true });
    const s = await start(owner, "app");
    if (!s) return Response.json({ error: "Zoom isn't set up on this server." }, { status: 404 });
    return Response.json({ url: s.url });
  } catch (e) {
    return apiError(e);
  }
}
