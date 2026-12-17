// The busy envelope (components/Busy.tsx; the iPhone's BusyBuddy.swift keeps the same numbers): when
// it shows up and for how long. Pure, so the timing is tested (test/busy.test.ts).
//
// Work that finishes inside SHOW_AFTER_MS never shows it. Once it shows, it stays at least
// MIN_VISIBLE_MS so it doesn't flicker, then ends with a check pop (DONE_MS) or, if anything in that
// stretch failed, a wobble (FAIL_MS). Several requests at once share one envelope.

export const SHOW_AFTER_MS = 300;
export const MIN_VISIBLE_MS = 600;
export const DONE_MS = 750;
export const FAIL_MS = 950;

export type BusyPhase = "idle" | "working" | "done" | "failed";

export type BusyState = {
  phase: BusyPhase;
  running: number; // requests in flight
  startedAt: number; // when the first of them started (running went 0 → 1)
  shownAt: number; // when "working" showed
  phaseAt: number; // when "done" / "failed" started
  failed: boolean; // something in this stretch failed
};

export const IDLE: BusyState = { phase: "idle", running: 0, startedAt: 0, shownAt: 0, phaseAt: 0, failed: false };

export function start(s: BusyState, now: number): BusyState {
  // A new request during the flourish brings the envelope straight back to work.
  if (s.phase === "done" || s.phase === "failed") return settle({ ...s, phase: "working", running: s.running + 1, startedAt: now, shownAt: now, failed: false }, now);
  if (s.running === 0 && s.phase === "idle") return settle({ ...s, running: 1, startedAt: now, failed: false }, now);
  return settle({ ...s, running: s.running + 1 }, now);
}

export function finish(s: BusyState, now: number, ok: boolean): BusyState {
  return settle({ ...s, running: Math.max(0, s.running - 1), failed: s.failed || !ok }, now);
}

// Moves on to whatever phase `now` calls for.
export function settle(s: BusyState, now: number): BusyState {
  for (;;) {
    const next = advance(s, now);
    if (next === s) return s;
    s = next;
  }
}

function advance(s: BusyState, now: number): BusyState {
  switch (s.phase) {
    case "idle":
      if (s.running > 0 && now - s.startedAt >= SHOW_AFTER_MS) return { ...s, phase: "working", shownAt: s.startedAt + SHOW_AFTER_MS };
      if (s.running === 0 && (s.startedAt || s.failed)) return { ...IDLE }; // fast work: nothing to show
      return s;
    case "working":
      if (s.running === 0 && now - s.shownAt >= MIN_VISIBLE_MS) return { ...s, phase: s.failed ? "failed" : "done", phaseAt: Math.max(now, s.shownAt + MIN_VISIBLE_MS) };
      return s;
    case "done":
    case "failed":
      if (now - s.phaseAt >= (s.phase === "done" ? DONE_MS : FAIL_MS)) return { ...IDLE };
      return s;
  }
}

// How long until the state changes by itself (null: only a start or finish changes it).
export function nextWake(s: BusyState, now: number): number | null {
  switch (s.phase) {
    case "idle":
      return s.running > 0 ? Math.max(0, s.startedAt + SHOW_AFTER_MS - now) : null;
    case "working":
      return s.running === 0 ? Math.max(0, s.shownAt + MIN_VISIBLE_MS - now) : null;
    case "done":
      return Math.max(0, s.phaseAt + DONE_MS - now);
    case "failed":
      return Math.max(0, s.phaseAt + FAIL_MS - now);
  }
}

// Which requests show the envelope by default: anything that changes something. Reads opt in
// (opening a conversation), and background work opts out (marking read, polls).
export function showsBusy(method: string | undefined, asked: boolean | undefined): boolean {
  if (asked !== undefined) return asked;
  return !!method && method.toUpperCase() !== "GET";
}
