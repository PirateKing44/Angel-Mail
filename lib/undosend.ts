// Undo send (roadmap UI.10): Send closes the composer at once, then the email waits a few seconds
// before it goes, so Undo (Z, ⌘Z or the toast's button) can bring it back into the composer. Pure,
// shared with the client; the timer is passed in so the tests run without waiting.

// Settings → Inbox → Sending → "Undo send": how long an email waits. 0 sends at once, as before.
export const UNDO_SEND_CHOICES = [0, 5, 10, 20, 30] as const;
export const DEFAULT_UNDO_SEND = 10;

export function cleanUndoSeconds(v: unknown): number {
  return typeof v === "number" && (UNDO_SEND_CHOICES as readonly number[]).includes(v) ? v : DEFAULT_UNDO_SEND;
}

export function undoSendLabel(seconds: number): string {
  return seconds ? `${seconds} seconds` : "Off";
}

type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export type HeldSend = {
  // Takes the email back if it hasn't started going: true when it was stopped, false when too late.
  cancel: () => boolean;
  // Sends it now (another email was sent, the page is closing). Does nothing once it went or was stopped.
  now: () => void;
  state: () => "waiting" | "sent" | "cancelled";
};

// Calls `go` once after `ms`, unless cancelled first. Exactly one of the two ever happens.
export function holdSend(ms: number, go: () => void, timers: Timers = realTimers): HeldSend {
  let state: "waiting" | "sent" | "cancelled" = "waiting";
  const fire = () => {
    if (state !== "waiting") return;
    state = "sent";
    timers.clear(handle);
    go();
  };
  const handle = timers.set(fire, Math.max(0, ms));
  return {
    cancel: () => {
      if (state !== "waiting") return false;
      state = "cancelled";
      timers.clear(handle);
      return true;
    },
    now: fire,
    state: () => state,
  };
}
