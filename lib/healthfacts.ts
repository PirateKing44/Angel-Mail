import "server-only";
import { q } from "./db.ts";
import { isDemo } from "./auth.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";
import { versionOf, type HealthFacts } from "./health.ts";
import { APPLIED_SQL, label, planMigrations, type AppliedRow } from "./migrations.ts";
import pkg from "@/package.json";

// The facts behind /api/health (lib/health.ts judges them), gathered here so the alert check
// (lib/opscheck.ts) reads exactly what the public check shows. Call it in the system scope: the oldest
// waiting job is any account's.
export async function healthFacts(): Promise<HealthFacts> {
  const demo = isDemo();
  const engine = process.env.DATABASE_URL && !(process.env.VERCEL && demo) ? "postgres" : "embedded";
  const f: HealthFacts = {
    // SM_BUILD_SHA is written in at build time (next.config.ts), so it is read by name.
    version: versionOf({ ...process.env, SM_BUILD_SHA: process.env.SM_BUILD_SHA }, pkg.version),
    demo,
    database: { ok: false, engine },
    migrations: { tracked: false },
    mail: { gmail: config().providers.gmail && !!process.env.GOOGLE_CLIENT_ID?.trim() && !!process.env.GOOGLE_CLIENT_SECRET?.trim() },
    jobs: { present: false },
  };
  const t0 = Date.now();
  try {
    await q("select 1");
    f.database = { ok: true, engine, ms: Date.now() - t0 };
  } catch (e) {
    log.error("health database", e);
    return f;
  }
  try {
    const [t] = await q<{ migrations: boolean; jobs: boolean }>(
      "select to_regclass('schema_migrations') is not null as migrations, to_regclass('ai_jobs') is not null as jobs",
    );
    if (t?.migrations) {
      // lib/migrations.ts: up to date when nothing this code has is still pending or was edited.
      const applied = await q<AppliedRow>(APPLIED_SQL);
      const plan = planMigrations(applied.map((r) => ({ ...r, id: Number(r.id) })));
      const latest = applied.at(-1);
      f.migrations = { tracked: true, applied: applied.length, latest: latest ? label(latest) : null, upToDate: !plan.pending.length && !plan.changed.length };
    }
    if (t?.jobs) {
      const [j] = await q<{ s: number | null }>("select extract(epoch from now() - min(queued_at))::int as s from ai_jobs where status = 'waiting'");
      f.jobs = { present: true, waitingSeconds: Number(j?.s ?? 0) };
    }
  } catch (e) {
    log.error("health details", e);
  }
  return f;
}
