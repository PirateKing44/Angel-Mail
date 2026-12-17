// Who may sign in, and what Google is asked for (docs/OPEN-SOURCE-PLAN.md 1.5, roadmap M3.3). Pure and
// tested (test/signin.test.ts); lib/auth.ts, the sign-in routes, the boot checklist and /setup read it.
//
// A self-hosted server belongs to one person (the maintainer, 2026-11-28): in single tenancy only the
// first ALLOWED_EMAILS address signs in (soleOwner), so nobody shares a server's data. Where several
// people use one deployment (`tenancy: "multi"`), each has an account of their own that the database
// keeps apart (lib/tenancy.ts), and both lists below count.
//
// Two lists in env, both optional, at least one needed:
// - ALLOWED_EMAILS: these Google accounts, exactly (comma-separated).
// - ALLOWED_DOMAINS: any account at these domains, for a Google Workspace org (comma-separated,
//   "example.com" or "@example.com"). Only an address Google says is verified gets in this way, and
//   public mail domains (gmail.com, outlook.com, …) are refused: they would let anyone in.

type Env = Record<string, string | undefined>;

// What the Google client is asked for (lib/google.ts authUrl). /setup lists the same scopes for the
// consent screen.
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  // Full Gmail access. Needed to send through Gmail's SMTP servers, which is how each recipient
  // gets their own tracked copy.
  "https://mail.google.com/",
  // Create events (with Zoom links) on the inbox's own calendar from the Schedule panel.
  "https://www.googleapis.com/auth/calendar.events",
] as const;

// The Google APIs the project must have switched on.
export const GOOGLE_APIS = ["Gmail API", "Google Calendar API"] as const;

export const CALLBACK_PATH = "/api/auth/callback";

export function redirectUriFor(appUrl: string): string {
  return `${appUrl.replace(/\/$/, "")}${CALLBACK_PATH}`;
}

// Domains anyone can get an address at. A domain rule for one of these would open the server to the world.
export const PUBLIC_MAIL_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "yandex.com",
  "zoho.com",
  "fastmail.com",
] as const;

export type AllowList = {
  emails: string[];
  domains: string[];
  // Domains given but not used, with why (shown in the boot checklist and /setup).
  refused: { domain: string; why: string }[];
};

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function list(v: string | undefined): string[] {
  return (v || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function readAllowList(env: Env): AllowList {
  const emails = [...new Set(list(env.ALLOWED_EMAILS))];
  const domains: string[] = [];
  const refused: AllowList["refused"] = [];
  for (const raw of list(env.ALLOWED_DOMAINS)) {
    const d = raw.replace(/^@/, "");
    if (!DOMAIN.test(d)) refused.push({ domain: raw, why: "not a domain name" });
    else if ((PUBLIC_MAIL_DOMAINS as readonly string[]).includes(d)) refused.push({ domain: d, why: "a public mail domain: anyone could sign in. List the address in ALLOWED_EMAILS instead" });
    else if (!domains.includes(d)) domains.push(d);
  }
  return { emails, domains, refused };
}

// Single tenancy: the one person this server is for, the first listed address. The rest of the list
// and any domain rule are left out, not let in.
export function soleOwner(a: AllowList): AllowList {
  return { ...a, emails: a.emails.slice(0, 1), domains: [] };
}

export const ONE_OWNER = "This server belongs to one person, and it isn't this address. Run a server of your own.";

export function hasAnyone(a: AllowList): boolean {
  return a.emails.length > 0 || a.domains.length > 0;
}

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1) : "";
}

// May this Google account sign in? A listed address always may (as before ALLOWED_DOMAINS existed);
// a domain match needs `verified` from Google at sign-in. A session already made passes `verified`
// true: it was checked when it was made.
export function mayUse(email: string, a: AllowList, verified: boolean): boolean {
  const e = email.trim().toLowerCase();
  if (!e) return false;
  if (a.emails.includes(e)) return true;
  return verified && a.domains.includes(domainOf(e));
}
