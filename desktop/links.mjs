// Which links the Mac app hands to macOS, and the sign-in links it takes (SEC.2). Pure, tested in
// test/desktop.test.ts.

// A link clicked in the app that isn't one of our pages. Web, mail and phone links open as before;
// one for another app (zoommtg:, slack:, …) opens after the owner says yes, since an email can carry
// any scheme; a few never open (they run code or reach local files).
const OPEN = new Set(["http:", "https:", "mailto:", "tel:"]);
const NEVER = new Set(["javascript:", "vbscript:", "data:", "blob:", "file:", "about:", "chrome:", "devtools:"]);

export function outsideLink(raw) {
  let u;
  try {
    u = new URL(String(raw || ""));
  } catch {
    return { kind: "never", scheme: "" };
  }
  const scheme = u.protocol.toLowerCase();
  if (OPEN.has(scheme)) return { kind: "open", scheme };
  if (NEVER.has(scheme)) return { kind: "never", scheme };
  return { kind: "ask", scheme };
}

// A sign-in the app started itself comes back within this long; another arriving (a link someone
// sent, opened from another app) is shown to the owner first.
export const SIGN_IN_WAIT_MS = 15 * 60_000;

export const expectingSignIn = (startedAt, now = Date.now()) => typeof startedAt === "number" && now - startedAt >= 0 && now - startedAt < SIGN_IN_WAIT_MS;

// The address a handoff code names, read only to show it (the server checks the code itself).
export function handoffEmail(token) {
  try {
    const part = String(token || "").split(".")[1] || "";
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof json.email === "string" ? json.email.slice(0, 200) : "";
  } catch {
    return "";
  }
}
