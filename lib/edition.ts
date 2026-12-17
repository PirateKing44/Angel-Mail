// Editions (docs/ROADMAP.md 0.4 and section 4, D4): the one place where the hosted cloud plugs into the
// core. The core never asks "is this the cloud?": it calls the edition, and the edition here, SELF_HOST,
// does what a self-hosted copy has always done. The private cloud package (cloud/, left out of the
// public export) brings its own edition, registered only when angel.config.ts `edition` (or env
// SM_EDITION) says "cloud" (lib/editionserver.ts). Pure and tested (test/edition.test.ts).
//
// The extension points, each with its self-host default:
// - signIn: who may keep a session (the allowlist), who may come in from Google (the allowlist), and
//   whether the sign-in page offers sign-up (no), with a page to see before Google (none).
// - onSignUp: after a new account's first sign-in (nothing).
// - onDeleteAccount: Delete my account, before anything is deleted; throwing stops the deletion
//   (nothing; the cloud ends the account's billing there).
// - mailboxLimit: how many inboxes an account may link (no limit), checked in lib/accounts.ts.
// - allowance: the skill runner's claim and refund (lib/skillrun.ts selfHostAllowance: every claim granted).
// - gateway: the routing a skill run plans with, per owner, and the calls on Sterling's own keys
//   (homeRouting: homePolicy + HOME_TABLE, no house keys, so nothing ever reaches `ask`).
// - settings / onboarding: extra Settings sections and the /welcome steps, as data the core draws
//   (components/EditionPanels.tsx); none.
// - notice: one thing the owner must act on, shown over the app (a key that stopped working; the cloud: a payment too): selfHostNotice.
// - routes: handlers under /api/edition/<path> (app/api/edition/[...path]); none, so every path is 404.
// - isOperator / operator: who runs the service, and the sections of the /operator page only they get
//   (nobody, none). Every route under admin/ is theirs alone, whatever it says (operatorRefusal).
// - migrations / dataTables: the edition's own tables, migrated after the core's by the same migrate()
//   in their own ledger, and listed for Export my data and Delete my account; none.
// - checks: lines for the boot checklist; none.
// - access: may this owner use the app now (the cloud: a live subscription); always yes.
// - daily: the edition's own once-a-day work, run by the ops task (lib/scheduler.ts); nothing.

import type { Check } from "./config.ts";
import type { DataTable } from "./datamap.ts";
import type { MigrationSet } from "./migrations.ts";
import { ONE_OWNER, mayUse, readAllowList, soleOwner } from "./signin.ts";
import { selfHostAllowance, type SkillHost } from "./skillrun.ts";
import { homeRouting, type Answer, type Attempt, type HomeRouting, type Routing } from "./router.ts";
import type { Ask } from "./ai.ts";
import { brokenId, brokenText, type Broken } from "./keytrouble.ts";
import { SITE_URL } from "./sentwith.ts";

export const EDITIONS = ["self-host", "cloud"] as const;
export type EditionId = (typeof EDITIONS)[number];

type Env = Record<string, string | undefined>;

// What the Google sign-in that just came back may do. `next` is where a browser goes afterwards (a
// path on this server); `invite` is the code that let a new sign-up in, passed on to onSignUp; `ref`
// is a referral code the sign-in page sent along (/?ref=…), added by the callback for onSignUp (the
// edition decides what it is worth; self-host ignores it).
export type Admission = { ok: true; isNew: boolean; next?: string; invite?: string; ref?: string } | { ok: false; status: number; message: string };

// A control in an edition's panel. `href` opens a page (with `field`, its value goes along as a query
// parameter); `post` sends JSON (`body`, plus `field`'s value) and follows a `url` in the answer, or
// draws the panel again; `copy` puts text on the clipboard.
export type PanelAction = {
  label: string;
  href?: string;
  post?: string;
  body?: Record<string, unknown>;
  copy?: string;
  // `wide`: a longer value, such as a list (the operator's routing table).
  field?: { name: string; placeholder: string; value?: string; wide?: boolean };
  primary?: boolean;
  danger?: boolean;
};
export type PanelRow = {
  title: string;
  note?: string;
  tag?: string;
  // A usage bar: `of` null is no limit.
  meter?: { used: number; of: number | null; label?: string; tone?: "ok" | "warn" | "full" };
  actions?: PanelAction[];
};
export type PanelStat = { label: string; value: string; note?: string };
export type PanelCard = { title?: string; note?: string; stats?: PanelStat[]; rows: PanelRow[] };
// One extra section in Settings (components/SettingsModal.tsx). `icon` is one of components/icons.tsx.
export type SettingsSection = { id: string; label: string; icon: string; group: string; words: string; cards: PanelCard[] };
// One step of /welcome. "doing": the page looks again in a little while.
export type OnboardingStep = { id: string; title: string; state: "done" | "doing" | "todo" | "waiting"; note: string; actions?: PanelAction[] };
export type Onboarding = {
  title: string;
  note: string;
  steps: OnboardingStep[];
  done: PanelAction;
  ready?: boolean;
  highlights?: string[];
};

// A notice over the app until the owner closes it or it is no longer true: one line and at most two buttons.
// `href` opens a page (`buy`: one that sells something, left out on the iPhone), `post` makes a change and
// closes it, neither just closes it.
export type NoticeAction = { label: string; href?: string; buy?: boolean; post?: string; body?: Record<string, unknown> };
export type Notice = { id: string; text: string; actions: NoticeAction[] };
export type NoticeFacts = { broken: Broken | null; noAi: boolean };

// A server of one's own runs on its owner's keys: add one, re-add one that stopped working, or let the
// hosted plan do it.
const HOSTED: NoticeAction = { label: "Use the hosted plan, AI included", href: SITE_URL, buy: true };
export function selfHostNotice(f: NoticeFacts): Notice | null {
  if (f.broken) return { id: brokenId(f.broken), text: `${brokenText(f.broken)}.`, actions: [{ label: "Re-add my key", href: "/?panel=ai" }, HOSTED] };
  if (f.noAi) return { id: "no-ai", text: "Add an AI key to turn on drafts and smart sorting.", actions: [{ label: "Add my key", href: "/?panel=ai" }, HOSTED] };
  return null;
}

// A route under /api/edition/<path>. `owner` is the signed-in owner (null only on a public route,
// which checks the caller itself, as the Stripe webhook does with its signature).
export type EditionRoute = {
  public?: boolean;
  // Only for whoever runs the service (isOperator). Every path under admin/ is, with or without this.
  operator?: boolean;
  GET?: (req: Request, ctx: { owner: string | null; path: string[] }) => Promise<Response>;
  POST?: (req: Request, ctx: { owner: string | null; path: string[] }) => Promise<Response>;
};

// Whether an owner may use the app (read, write and send mail, run AI) right now. Refused: the API
// answers 402 with `message`, and the client goes to `next` (a path on this server, e.g. /welcome to
// subscribe). Signing in, the edition's own routes, /welcome, Settings' edition sections, Export my
// data and Delete my account stay open.
export type Access = { ok: true } | { ok: false; message: string; next: string };

// /signup (app/signup): what a new person sees before Google's own pages, as data. `image` is an animation
// of what to click, `still` the same in one picture for people who asked for less motion (both in public/).
export type SignUpGuide = {
  title: string;
  note: string;
  image: { src: string; still: string; width: number; height: number; alt: string };
  steps: { title: string; note?: string }[];
  button: string;
};

export type Edition = {
  id: EditionId;
  signIn: {
    // A session made earlier: may it still be used? (Checked on every request; keep it cheap.)
    session: (email: string) => Promise<boolean>;
    // A Google sign-in that just came back, before anything is stored for it. `invite`: the code the
    // sign-in page sent along, "" when none.
    admit: (a: { email: string; verified: boolean; invite: string }) => Promise<Admission>;
    // What the sign-in page offers besides signing in: null, or sign-up (with an invite code field, and
    // with `guide` a page shown between the sign-up button and Google, app/signup).
    signUp: () => { inviteOnly: boolean; guide?: SignUpGuide } | null;
  };
  // A new account's first sign-in finished (its tokens are kept, its session set).
  onSignUp: (owner: string, account: string, admission: Extract<Admission, { ok: true }>) => Promise<void>;
  // Delete my account (lib/accountdata.ts), before any row is deleted. `alone`: the owner is the
  // account's last member, so the account goes too. Throw an HttpError to refuse (nothing is deleted).
  // Never called for the demo mailbox's reset.
  onDeleteAccount: (owner: string, account: string, alone: boolean) => Promise<void>;
  // How many inboxes the account may have in all, the sign-in's own included; null: no limit.
  mailboxLimit: (owner: string, account: string) => Promise<number | null>;
  allowance: Pick<SkillHost, "claim" | "refund" | "allowance">;
  gateway: {
    // The owner's routing (lib/router.ts Routing), from the server's own engines and demo flag.
    routing: (owner: string, home: HomeRouting) => Promise<Routing>;
    // One call on Sterling's keys (an attempt with keys "house"), through lib/llm.ts askModel.
    ask: (owner: string, a: Attempt, ask: Ask) => Promise<Answer>;
  };
  settings: (owner: string) => Promise<SettingsSection[]>;
  // Who runs the service, and what their page (/operator) shows. Never part of `settings`.
  isOperator: (owner: string) => boolean;
  operator: (owner: string) => Promise<SettingsSection[]>;
  onboarding: (owner: string) => Promise<Onboarding | null>;
  // Something the owner has to act on, shown over the app (/api/me `notice`); null when there is nothing.
  notice: (owner: string, facts: NoticeFacts) => Promise<Notice | null>;
  routes: Record<string, EditionRoute>;
  migrations: MigrationSet | null;
  dataTables: DataTable[];
  checks: (env: Env) => Check[];
  access: (owner: string) => Promise<Access>;
  // Counts only (lib/schedule.ts countsOf): what it did, for the run's log line.
  daily: () => Promise<Record<string, number>>;
};

// What the module at the `@angelmail/edition` alias exports (next.config.ts, tsconfig.json): the cloud
// package's cloud/index.ts when that folder is in this copy, else lib/edition-none.ts (null).
export type EditionModule = {
  id: EditionId;
  create: () => Edition;
};

// A self-hosted copy has no keys of Sterling's: today's routing, and a house call can't happen.
export const selfHostGateway: Edition["gateway"] = {
  routing: async (_owner, home) => homeRouting(home),
  ask: async () => {
    throw new Error("Sterling's models aren't set up on this server");
  },
};

// A self-hosted copy: the allowlist (ALLOWED_EMAILS, ALLOWED_DOMAINS; lib/signin.ts) decides, nothing is
// metered or limited, and there are no extra pages, routes or tables.
// `tenancy`: single is one person's server (lib/signin.ts soleOwner); multi lets everyone listed in, each
// in an account of their own.
export function selfHostEdition(env: Env = process.env, tenancy: "single" | "multi" = "single"): Edition {
  const list = () => (tenancy === "multi" ? readAllowList(env) : soleOwner(readAllowList(env)));
  const allowed = (email: string, verified: boolean) => mayUse(email, list(), verified);
  const refusal = (email: string, verified: boolean) => (mayUse(email, readAllowList(env), verified) ? ONE_OWNER : `${email} is not allowed to use this mailbox.`);
  return {
    id: "self-host",
    signIn: {
      session: async (email) => allowed(email, true),
      admit: async ({ email, verified }) => (allowed(email, verified) ? { ok: true, isNew: false } : { ok: false, status: 403, message: refusal(email, verified) }),
      signUp: () => null,
    },
    onSignUp: async () => {},
    onDeleteAccount: async () => {},
    mailboxLimit: async () => null,
    allowance: selfHostAllowance,
    gateway: selfHostGateway,
    settings: async () => [],
    isOperator: () => false,
    operator: async () => [],
    onboarding: async () => null,
    notice: async (_owner, f) => selfHostNotice(f),
    routes: {},
    migrations: null,
    dataTables: [],
    checks: () => [],
    access: async () => ({ ok: true }),
    daily: async () => ({}),
  };
}

// Which edition runs: the configured one when this copy has its package, else self-host (and the
// boot checklist says why). A copy with the cloud package but configured as self-host (the maintainers' own,
// offering A) runs exactly as one without it.
export function chooseEdition(configured: EditionId, mod: EditionModule | null, env: Env = process.env, tenancy: "single" | "multi" = "single"): { edition: Edition; checks: Check[] } {
  if (configured === "self-host") return { edition: selfHostEdition(env, tenancy), checks: [] };
  if (!mod || mod.id !== configured) {
    return {
      edition: selfHostEdition(env, tenancy),
      checks: [{ level: "error", key: "edition", message: `edition is "${configured}", but this copy doesn't have that edition's package (cloud/); running as self-host.` }],
    };
  }
  const edition = mod.create();
  return { edition, checks: edition.checks(env) };
}

// The route for a path under /api/edition, or null (404).
export function editionRoute(e: Pick<Edition, "routes">, path: string[]): EditionRoute | null {
  const key = path.join("/");
  return Object.hasOwn(e.routes, key) ? e.routes[key] : null;
}

// The operator's lock: the one check in front of every operator route and the /operator page
// (app/api/edition/[...path], app/api/edition/operator, app/operator). Anyone else gets the same 404 a
// path that doesn't exist gets. A change also needs a Google sign-in from the last hour, so a session
// left open on some device can look but not touch.
export const OPERATOR_FRESH_MS = 60 * 60_000;
export const OPERATOR_PAGE = "/operator";
export const OPERATOR_SIGN_IN = `/api/auth/google?next=${OPERATOR_PAGE}`;
export const OPERATOR_STALE = "Sign in with Google again to make changes here.";

export const isOperatorPath = (route: Pick<EditionRoute, "operator"> | null, path: string[]): boolean => route?.operator === true || path[0] === "admin";

export const signInIsFresh = (signedInAt: number | null, now: number): boolean => signedInAt !== null && signedInAt <= now + 60_000 && now - signedInAt <= OPERATOR_FRESH_MS;

export function operatorRefusal(a: { operator: boolean; changes: boolean; signedInAt: number | null; now: number }): { status: number; error: string; signIn?: string } | null {
  if (!a.operator) return { status: 404, error: "Not found" };
  if (a.changes && !signInIsFresh(a.signedInAt, a.now)) return { status: 403, error: OPERATOR_STALE, signIn: OPERATOR_SIGN_IN };
  return null;
}

// Where /api/auth/google?next= may lead after signing in: an app's OAuth consent, or the operator's page.
export const signInNext = (next: string): string | null => (next.startsWith("/oauth/authorize?") || next === OPERATOR_PAGE ? next : null);

// Where a browser may be sent after signing in: a path on this server, never another site.
export function safeNext(next: string | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
