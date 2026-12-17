// Asking for a GitHub star, from inside the app (2026-11-02). Pure and shared with the client; tested in
// test/starprompt.test.ts. app/api/star says which repository and how many stars it has; MailApp counts
// what you get done and shows components/StarPrompt.tsx.
//
// After the 5th thing you get done (an email sent, a conversation marked done, trashed, moved), a small
// card asks for a star. "Not now" asks once more 50 things later; a star or that second "Not now" ends
// it. The count lives in this browser (localStorage), so each device asks on its own. The card only
// shows while the repository is public: GitHub answers 404 for a private one, and then nothing asks.
//
// Besides the card, a small "Star on GitHub" box sits at the bottom of the right-hand panel (and of the
// phone layout's folder drawer) all the time (2026-11-06) until a star is given on this device
// (`starred`); "Not now" on the card leaves the box where it is.

type Env = Record<string, string | undefined>;

export const DEFAULT_STAR_REPO = "PirateKing44/Angel-Mail"; // lib/publicdemo.ts DEFAULT_REPO_URL
export const FIRST_ASK = 5;
export const ASK_AGAIN = 50;
export const MAX_ASKS = 2;

export type StarState = { count: number; asks: number; next: number; over: boolean; starred: boolean };
export const NEW_STAR_STATE: StarState = { count: 0, asks: 0, next: FIRST_ASK, over: false, starred: false };

const whole = (v: unknown, min: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min ? v : null);

// What localStorage holds; anything unreadable starts over.
export function readStarState(raw: string | null): StarState {
  try {
    const v = JSON.parse(raw || "null");
    if (!v || typeof v !== "object") return NEW_STAR_STATE;
    return {
      count: whole(v.count, 0) ?? 0,
      asks: whole(v.asks, 0) ?? 0,
      next: whole(v.next, 1) ?? FIRST_ASK,
      over: v.over === true,
      starred: v.starred === true,
    };
  } catch {
    return NEW_STAR_STATE;
  }
}

export const counted = (s: StarState): StarState => ({ ...s, count: s.count + 1 });

// A star given from the panel box or the menu: the card never asks again either.
export const starGiven = (s: StarState): StarState => ({ ...s, over: true, starred: true });

export const dueToAsk = (s: StarState): boolean => !s.over && s.asks < MAX_ASKS && s.count >= s.next;

export function answered(s: StarState, answer: "star" | "later"): StarState {
  const asks = s.asks + 1;
  if (answer === "star") return { ...s, asks, over: true, starred: true };
  return { ...s, asks, next: s.count + ASK_AGAIN, over: asks >= MAX_ASKS };
}

// "owner/name" as GitHub allows it; null otherwise.
export function cleanRepo(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(s) && !/\/\.\.?$/.test(s) ? s : null;
}

// STAR_REPO in env: a repository to ask for ("owner/name" or its github.com address), "off" to never
// ask. Unset or unreadable: this project's own repository, so a copy run by someone else still points
// people at the source.
export function starRepo(env: Env): string | null {
  const v = (env.STAR_REPO || "").trim();
  if (/^(off|0|false|no)$/i.test(v)) return null;
  return cleanRepo(v) || DEFAULT_STAR_REPO;
}

// STAR_PREVIEW=1: show the ask while the repository is still private or GitHub can't be reached, to try
// it out before launch (2026-11-09). The button then opens a page only people with access to
// the repository can see; the count is whatever GitHub shows, usually none. Never on in a public demo.
export function starPreview(env: Env): boolean {
  return /^(1|on|true|yes)$/i.test((env.STAR_PREVIEW || "").trim()) && !/^(1|on|true|yes)$/i.test((env.DEMO_PUBLIC || "").trim());
}

// 7, 999, 1.2k, 12k, 1.2M: the count on the button.
export function starsText(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1000) return String(Math.floor(n));
  const [d, unit] = n < 1e6 ? [1e3, "k"] : [1e6, "M"];
  const v = n / d;
  return `${v < 10 ? Math.floor(v * 10) / 10 : Math.floor(v)}${unit}`;
}
