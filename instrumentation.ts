// Runs once when the server starts: prints what the configuration is still missing (lib/config.ts)
// and, until it is set up, where to finish (/setup, lib/setup.ts) as the checklist's last line,
// then starts the built-in runner for the scheduled tasks where Vercel Cron doesn't run them
// (lib/schedule.ts; SM_RUNNER=on|off).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { bootCheck, config, isDemoEnv, formatEditionChecks } = await import("./lib/config.ts");
  // `next build` loads this file too; only a running server prints the setup link and schedules work.
  const building = process.env.NEXT_PHASE === "phase-production-build";
  const { edition, editionChecks: checksOf } = await import("./lib/editionserver.ts");
  // Not set up yet: where to finish (/setup), with the code that lets it write .env.local here. An
  // edition that takes sign-ups (the cloud's invites) needs nobody in ALLOWED_EMAILS.
  const { setupCode, setupLine } = await import("./lib/setup.ts");
  const line = building ? null : setupLine(process.env, (process.env.APP_URL || `http://localhost:${process.env.PORT || 3400}`).trim(), setupCode(), isDemoEnv(process.env), edition().signIn.signUp() !== null, config().tenancy === "multi");
  bootCheck(undefined, line);
  // The edition's own lines (lib/edition.ts): why a configured edition didn't load, the cloud's settings.
  const editionChecks = checksOf();
  if (editionChecks.length) {
    const { log } = await import("./lib/log.ts");
    (editionChecks.some((c) => c.level !== "info") ? log.warn : log.info)("edition config", { checks: formatEditionChecks(editionChecks) });
  }
  // The public demo (lib/publicdemo.ts): what it switches off, and keys it shouldn't hold.
  const { publicDemoChecks } = await import("./lib/publicdemo.ts");
  const demoChecks = publicDemoChecks(process.env, isDemoEnv(process.env));
  if (demoChecks.length) {
    const { log } = await import("./lib/log.ts");
    (demoChecks.some((c) => c.level !== "info") ? log.warn : log.info)("public demo", { checks: demoChecks.map((c) => `${c.key}: ${c.message}`) });
  }
  if (building) return;
  if (line) (await import("./lib/log.ts")).log.info("setup", { next: line });
  const { runnerSetting } = await import("./lib/schedule.ts");
  const runner = runnerSetting(process.env, isDemoEnv(process.env));
  if (!runner.on) {
    if (!process.env.VERCEL || process.env.SM_RUNNER) (await import("./lib/log.ts")).log.info("schedule runner off", { why: runner.why });
    return;
  }
  const { startScheduler } = await import("./lib/scheduler.ts");
  startScheduler(runner.why);
}
