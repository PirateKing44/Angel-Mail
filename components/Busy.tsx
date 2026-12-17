"use client";

import { useSyncExternalStore } from "react";
import { IDLE, finish, nextWake, settle, start, type BusyState } from "@/lib/busy.ts";

// The little envelope that flaps its wings while a tap is still working on the server (lib/busy.ts
// decides when). api() reports every request that changes something; `track()` covers anything else.

let state: BusyState = IDLE;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: BusyState) {
  if (timer) clearTimeout(timer);
  timer = null;
  state = next;
  const wait = nextWake(state, Date.now());
  if (wait !== null) timer = setTimeout(() => set(settle(state, Date.now())), wait + 5);
  listeners.forEach((l) => l());
}

export function busyStart() {
  set(start(state, Date.now()));
}

export function busyFinish(ok: boolean) {
  set(finish(state, Date.now(), ok));
}

export async function track<T>(work: Promise<T>): Promise<T> {
  busyStart();
  try {
    const r = await work;
    busyFinish(true);
    return r;
  } catch (e) {
    busyFinish(false);
    throw e;
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export default function Busy() {
  const s = useSyncExternalStore(
    subscribe,
    () => state,
    () => IDLE,
  );
  if (s.phase === "idle") return null;
  const label = s.phase === "failed" ? "That didn't work" : s.phase === "done" ? "Done" : "Working…";
  return (
    <div className={`busy busy-${s.phase}`} role="status" aria-live="polite" aria-label={label}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <ellipse className="busy-shadow" cx="32" cy="57" rx="12" ry="2.6" />
        <g className="busy-body">
          <g className="busy-wing busy-wing-l">
            <path d="M15.5 28.5 C 12 23.5, 7 20.5, 2.5 21.5 C 2.5 24.5, 3.5 26.5, 5.5 27.6 C 4.6 29.6, 5.6 31, 8.4 31.6 C 8 33.4, 9.8 34.8, 15.5 35.2 Z" />
          </g>
          <g className="busy-wing busy-wing-r">
            <path d="M48.5 28.5 C 52 23.5, 57 20.5, 61.5 21.5 C 61.5 24.5, 60.5 26.5, 58.5 27.6 C 59.4 29.6, 58.4 31, 55.6 31.6 C 56 33.4, 54.2 34.8, 48.5 35.2 Z" />
          </g>
          <rect className="busy-env" x="14.5" y="22" width="35" height="24" rx="5" />
          <path className="busy-flap" d="M16.5 24.5 Q 32 37 47.5 24.5" />
          <path className="busy-seal" d="M32 33.6 c-2.4-1.7-3.7-2.9-3.7-4.3 a1.85 1.85 0 0 1 3.7-0.5 a1.85 1.85 0 0 1 3.7 0.5 c0 1.4-1.3 2.6-3.7 4.3 z" />
          <g className="busy-eyes">
            <circle cx="25.5" cy="38.5" r="1.8" />
            <circle cx="38.5" cy="38.5" r="1.8" />
          </g>
          <path className="busy-smile" d="M29.6 41.2 q 2.4 2.2 4.8 0" />
          <circle className="busy-cheek" cx="22.4" cy="41.6" r="1.7" />
          <circle className="busy-cheek" cx="41.6" cy="41.6" r="1.7" />
        </g>
        <g className="busy-check">
          <circle cx="32" cy="32" r="17" />
          <path d="M24.5 32.5 l5 5 l10-11" />
        </g>
        <g className="busy-puff">
          <circle cx="32" cy="9" r="2.2" />
          <circle cx="53" cy="20" r="1.8" />
          <circle cx="55" cy="44" r="2" />
          <circle cx="11" cy="20" r="1.8" />
          <circle cx="9" cy="44" r="2" />
          <circle cx="32" cy="55" r="1.6" />
        </g>
        <g className="busy-oops">
          <circle cx="52" cy="14" r="7" />
          <path d="M52 10 v4.6 M52 17.6 v0.4" />
        </g>
      </svg>
    </div>
  );
}
