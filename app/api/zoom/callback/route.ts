import { cookies } from "next/headers";
import { currentEmail, HttpError, isDemo, verifyPurpose } from "@/lib/auth.ts";
import { audit, ownerActor } from "@/lib/auditlog.ts";
import { limited } from "@/lib/limiter.ts";
import { log } from "@/lib/log.ts";
import { useNonce } from "@/lib/session.ts";
import { forOwner } from "@/lib/tenants.ts";
import { APP_NAME } from "@/lib/brand.ts";
import { startOf } from "@/lib/zoomauth.ts";
import { connect, setDemoZoom } from "@/lib/zoomconnect.ts";

// Zoom sends the person back here after they allow (or refuse) Connect Zoom (UI.24). The redirect URL
// registered in the Zoom app is exactly this path on APP_URL.
//
// Started in a browser tab of ours: the nonce cookie set by /api/zoom/connect must match, and the
// session, if any, must be the owner who started it. Started in the Mac app: the system browser has
// neither, so the signed, single-use state is what says whose connection it is.
//
// The page tells the window that opened it (the meeting panel's or Settings' popup) and closes, or goes
// back to the app through sterlingmail://zoom?ok=1 (the iPhone's sign-in sheet closes on it; the Mac
// asks to open the app).
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(ok: boolean, message: string, from: "web" | "app" | null) {
  const back =
    from === "app"
      ? `<p><a class="btn" href="sterlingmail://zoom?ok=${ok ? 1 : 0}">Back to ${esc(APP_NAME)}</a></p><p class="muted">You can close this tab.</p>`
      : `<p><a class="btn" href="/?panel=calendar">Back to ${esc(APP_NAME)}</a></p>`;
  const script =
    from === "app"
      ? `<script>setTimeout(function(){location.href="sterlingmail://zoom?ok=${ok ? 1 : 0}"},${ok ? 700 : 2500})</script>`
      : `<script>try{if(window.opener){window.opener.postMessage({type:"angel-zoom",ok:${ok}},location.origin);setTimeout(function(){window.close()},${ok ? 600 : 4000})}}catch(e){}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zoom · ${esc(APP_NAME)}</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:28rem;margin:18vh auto;padding:0 1.5rem;color:#1d2a24}h1{font-size:1.3rem}.muted{color:#6b7570;font-size:.9rem}.btn{display:inline-block;background:#0e3b2c;color:#fff;text-decoration:none;padding:.55rem 1rem;border-radius:8px}</style></head>
<body><h1>${ok ? "Zoom is connected" : "Zoom wasn't connected"}</h1><p>${esc(message)}</p>${back}${script}</body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export async function GET(req: Request) {
  const slow = await limited("auth", req);
  if (slow) return slow;
  const u = new URL(req.url);
  if (u.searchParams.get("demo") === "1" && isDemo()) {
    setDemoZoom(true);
    return page(true, "This is the demo: nothing was connected, and meetings get a pretend Zoom link.", "web");
  }
  const state = await verifyPurpose(u.searchParams.get("state") || "", "zoom");
  const from = state ? startOf(state.nonce) : null;
  if (!state || !from) return page(false, "This link expired. Press Connect Zoom again.", null);
  const jar = await cookies();
  const cookie = jar.get("sm_zoom_nonce")?.value;
  jar.delete({ name: "sm_zoom_nonce", path: "/api/zoom" });
  if (u.searchParams.get("error") || !u.searchParams.get("code")) {
    return page(false, u.searchParams.get("error") === "access_denied" ? "You didn't allow it in Zoom. Press Connect Zoom again whenever you like." : "Zoom didn't send a code back. Press Connect Zoom again.", from);
  }
  if (from === "web") {
    if (cookie !== state.nonce) return page(false, "This started in another browser. Press Connect Zoom again here.", from);
    const me = await currentEmail();
    if (me && me !== state.email) return page(false, `You're signed in to ${APP_NAME} as someone else now. Press Connect Zoom again.`, from);
  }
  if (!(await useNonce(state.nonce))) return page(false, "This link was already used. Press Connect Zoom again.", from);
  try {
    const r = await forOwner(state.email, async () => {
      const done = await connect(state.email, u.searchParams.get("code") || "");
      await audit({ owner: state.email, actor: ownerActor(), action: "zoom.connect", details: { via: from } });
      return done;
    });
    return page(true, r?.email ? `New meetings get their Zoom link from ${r.email}.` : "New meetings get their Zoom link from your Zoom account.", from);
  } catch (e) {
    log.warn("zoom.callback", { status: e instanceof HttpError ? e.status : 500 });
    return page(false, e instanceof HttpError ? e.message : "Something went wrong. Press Connect Zoom again.", from);
  }
}
