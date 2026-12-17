import "server-only";
import { HttpError, isDemo } from "./auth.ts";
import { q } from "./db.ts";
import { log } from "./log.ts";
import { DEMO_OWNER } from "./persona.ts";
import { asSystem } from "./scope.ts";
import { PUBLIC_DEMO_OFF, nextReset, publicDemo, resetSlot, type PublicDemo } from "./publicdemo.ts";

// The public demo's server side (lib/publicdemo.ts is the pure part): its settings, the refusals,
// and the reset on a schedule.

export const publicDemoNow = (): PublicDemo => publicDemo(process.env, isDemo());

// Throws a 403 with the visitor's message when this server is the public demo.
export function refuseInPublicDemo(what: keyof typeof PUBLIC_DEMO_OFF): void {
  if (publicDemoNow().on) throw new HttpError(403, PUBLIC_DEMO_OFF[what]);
}

// What the banner needs (/api/me): null unless this is the public demo.
export function publicDemoInfo(now = Date.now()) {
  const p = publicDemoNow();
  if (!p.on) return null;
  return { resetMinutes: p.resetMinutes, nextResetAt: nextReset(now, p.resetMinutes), repoUrl: p.repoUrl, signUpUrl: p.signUpUrl };
}

// One claim per reset slot across every server of the deployment (scheduled_runs, as the scheduled
// tasks claim theirs: one conditional insert, N8). $1 slot, $2 who.
const CLAIM_RESET_SQL = `insert into scheduled_runs (task, slot, claimed_by) values ('demo-reset', $1, $2) on conflict (task, slot) do nothing returning tries`;
const FINISH_RESET_SQL = `update scheduled_runs set finished_at = now() where task = 'demo-reset' and slot = $1`;

const g = globalThis as unknown as { __smDemoSlot?: number; __smDemoResetting?: Promise<void> };

// Starts the demo over when a new slot has begun: this server's made-up mailbox at once, and every
// row visitors left (the same delete as Delete my account, which in the demo only starts over) once
// per slot across servers. Called on each app load (/api/me) and Inbox load (/api/threads); cheap
// when nothing is due (a number compared in memory).
export async function demoResetSoon(now = Date.now()): Promise<void> {
  const p = publicDemoNow();
  if (!p.on) return;
  const slot = resetSlot(now, p.resetMinutes);
  if (g.__smDemoSlot === slot) return g.__smDemoResetting;
  g.__smDemoSlot = slot;
  g.__smDemoResetting = (async () => {
    try {
      const { resetDemo } = await import("./demo.ts");
      resetDemo();
      const at = new Date(slot).toISOString();
      const mine = await asSystem("demo reset", () => q(CLAIM_RESET_SQL, [at, `pid-${process.pid}`]));
      if (!mine.length) return;
      const { deleteOwnerData } = await import("./accountdata.ts");
      const r = await deleteOwnerData(DEMO_OWNER);
      await asSystem("demo reset", () => q(FINISH_RESET_SQL, [at]));
      log.info("public demo reset", { slot: at, rows: Object.values(r.rows).reduce((a, b) => a + b, 0) });
    } catch (e) {
      log.error("public demo reset", e);
    }
  })();
  return g.__smDemoResetting;
}
