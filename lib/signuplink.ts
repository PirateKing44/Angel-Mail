// The sign-up links (app/signup, the sign-in page in components/MailApp.tsx). Pure, shared with the client,
// tested in test/edition.test.ts.

// Where the sign-up page's buttons lead, with what came along on the way in: from the Mac app, an invite
// code, a referral code. Anything else in the address is left behind.
export const SIGN_UP_PAGE = "/signup";
export function signUpHref(path: string, p: { app?: unknown; invite?: unknown; ref?: unknown }): string {
  const q = new URLSearchParams();
  const code = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9-]{4,64}$/.test(v.trim()) ? v.trim() : "");
  if (p.app === true || p.app === "1") q.set("app", "1");
  if (code(p.invite)) q.set("invite", code(p.invite));
  if (code(p.ref)) q.set("ref", code(p.ref));
  return `${path}${q.size ? `?${q}` : ""}`;
}
