// Which server the Mac app opens (docs/OPEN-SOURCE-PLAN.md 6.1). Pure, tested in test/desktop.test.ts.
// In order: SM_URL, url.txt beside the app (a build pinned to one server; git-ignored, so each
// person's own), the address saved from the first-run window, the local dev server when run from
// source, else null: main.mjs asks.

// Angel Mail's hosted service, offered as one click in the first-run window beside "your own server".
// SM_HOSTED_URL replaces it (a build for another hosted copy), `off` leaves only the address field.
export const HOSTED_SERVER = "https://app.angelmail.io";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/;

// A typed address as an origin. https only, except a server on this Mac (the dev server, the demo).
export function cleanServer(input) {
  let s = String(input || "").trim();
  if (!s) return { ok: false, error: "Enter your server's address." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (LOOPBACK.test(s.split(/[/:]/)[0]) ? "http://" : "https://") + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "That doesn't look like a web address." };
  }
  if (u.username || u.password) return { ok: false, error: "Leave the name and password out of the address." };
  if (u.protocol === "http:" && !LOOPBACK.test(u.hostname)) return { ok: false, error: "Use an https:// address (http only works for this Mac)." };
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "Use an https:// address." };
  return { ok: true, origin: u.origin };
}

// `saved` is what the first-run window stored ({ url }), `fileUrl` the contents of url.txt.
export function pickServer({ env = {}, fileUrl = "", saved = null, packaged = false }) {
  const pinned = (from, raw) => {
    const c = cleanServer(raw);
    return c.ok ? { url: c.origin, pinned: true, from } : null;
  };
  if (env.SM_URL?.trim()) return pinned("SM_URL", env.SM_URL);
  if (fileUrl.trim()) return pinned("url.txt", fileUrl);
  const s = cleanServer(saved?.url);
  if (s.ok) return { url: s.origin, pinned: false, from: "saved" };
  if (!packaged) return { url: "http://localhost:3400", pinned: false, from: "dev" };
  return null;
}

// The answer of GET /api/health (lib/health.ts) says this is one of ours, even while it isn't ready.
export function looksLikeServer(body) {
  return !!body && typeof body === "object" && typeof body.ok === "boolean" && "version" in body;
}

// The hosted service the first-run window offers, or null when the build turns it off.
export function hostedServer(env = {}) {
  const raw = String(env.SM_HOSTED_URL || "").trim();
  if (raw.toLowerCase() === "off") return null;
  const c = cleanServer(raw || HOSTED_SERVER);
  return c.ok ? c.origin : HOSTED_SERVER;
}
