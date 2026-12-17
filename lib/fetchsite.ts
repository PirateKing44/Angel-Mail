// Was this request a page the browser opened by itself (typed, a bookmark, an app loading it), or one
// reached from another page (a link clicked, a form, a redirect from elsewhere)? Browsers say so in
// Sec-Fetch-Site: "none" for the first, "cross-site", "same-site" or "same-origin" for the second.
// Clients that don't send it (the iPhone app's URLSession, older browsers) count as opened directly:
// an attacker can't make a modern browser leave it out. Pure, tested in test/fetchsite.test.ts (SEC.2).
export function openedDirectly(req: { headers: Pick<Headers, "get"> }): boolean {
  const site = (req.headers.get("sec-fetch-site") || "").trim().toLowerCase();
  return site === "" || site === "none";
}

// The Mac app (Electron, which names itself in its user agent) or the iPhone app's own requests
// (APIClient: "SterlingMailApp/…"). A person's ordinary browser is neither, and whoever sends them a
// link can't change what their browser says.
export function fromOurApp(req: { headers: Pick<Headers, "get"> }): boolean {
  const ua = req.headers.get("user-agent") || "";
  return /\bElectron\/\d/.test(ua) || /\b(SterlingMailApp|AngelMailApp)\//.test(ua);
}
