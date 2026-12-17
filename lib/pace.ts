// Pacing for background reads (pure, tested in test/pace.test.ts).
//
// Gmail counts quota units per minute per user, and every app reading the mailbox for that user in
// the same Google project shares them. New Google Cloud projects get 6,000 units a minute per user
// (older ones 15,000). A thread read with format=metadata costs 10 units, so the mailbox study at
// full speed (four reads at a time) used the whole minute within seconds, and the Inbox the owner
// had just opened was refused. Background work is held to about half the new limit, so the app
// always has the other half.

/** Gmail's per-user budget on a new project, in quota units a minute. */
export const GMAIL_UNITS_PER_MINUTE = 6_000;
/** The share of it background reads may use. */
export const BACKGROUND_SHARE = 0.5;
/** Quota units of one `users.threads.get`. */
export const THREAD_GET_UNITS = 10;

/** Milliseconds between the starts of two background reads costing `units` each. */
export function gapFor(units: number, perMinute = GMAIL_UNITS_PER_MINUTE, share = BACKGROUND_SHARE): number {
  const reads = (perMinute * share) / Math.max(1, units);
  return Math.ceil(60_000 / reads);
}

/** The study's spacing: 200 ms, five thread reads a second, 3,000 units a minute. */
export const STUDY_GAP_MS = gapFor(THREAD_GET_UNITS);

/**
 * Like a concurrency-limited map, but no two calls start less than `gapMs` apart. Results keep the
 * input order. `sleep` is injectable for tests.
 */
export async function pacedMap<T, R>(
  items: T[],
  limit: number,
  gapMs: number,
  fn: (t: T) => Promise<R>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let nextStart = now();
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
      while (next < items.length) {
        const idx = next++;
        const at = nextStart;
        nextStart = Math.max(nextStart, now()) + gapMs;
        const wait = at - now();
        if (wait > 0) await sleep(wait);
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}
