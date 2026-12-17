// /api/health (roadmap F.8, docs/OPEN-SOURCE-PLAN.md 5.4): for uptime checks and the setup wizard.
// Public, so it says only whether the parts work: never a secret, an address, or a count of mail.
// Pure and tested (test/health.test.ts); the route gathers the facts.

type Env = Record<string, string | undefined>;

export type HealthFacts = {
  version: string;
  demo: boolean;
  database: { ok: boolean; engine: "postgres" | "embedded"; ms?: number };
  // From schema_migrations (roadmap F.3); `latest` is the newest one applied, `upToDate` false when
  // this code has one the database hasn't run (or one was edited after it ran).
  migrations: { tracked: false } | { tracked: true; applied: number; latest: string | null; upToDate?: boolean };
  mail: { gmail: boolean };
  // The job queue (lib/jobs.ts), when its table exists: how long the oldest waiting job has waited.
  jobs: { present: false } | { present: true; waitingSeconds: number };
};

// The commit this build came from, if anyone said: Vercel's git deploys, a Docker build arg, or the
// build itself (next.config.ts reads git). Short form only.
export function versionOf(env: Env, pkg: string): string {
  const sha = env.VERCEL_GIT_COMMIT_SHA || env.SOURCE_COMMIT || env.GIT_SHA || env.SM_BUILD_SHA || "";
  const clean = /^[0-9a-f]{7,40}$/i.test(sha.trim()) ? sha.trim().slice(0, 12) : "";
  return clean ? `${pkg}+${clean}` : pkg;
}

// Ready to answer mail: the database answers and, outside the demo, a mail provider is set up.
// Waiting jobs and migrations are reported, not judged (a worker may be off on purpose).
export function healthReport(f: HealthFacts): { status: 200 | 503; body: Record<string, unknown> } {
  const ok = f.database.ok && (f.demo || f.mail.gmail) && !("upToDate" in f.migrations && f.migrations.upToDate === false);
  return {
    status: ok ? 200 : 503,
    body: { ok, version: f.version, demo: f.demo, database: f.database, migrations: f.migrations, mail: f.mail, jobs: f.jobs },
  };
}

// ---- The public /status page (roadmap M4.5) ----

// What /status shows, read from /api/health's body and nothing else: one line per part, its state and
// a few words. Shared with the client (components/StatusPage.tsx).
export type StatusLine = { part: string; state: "ok" | "warn" | "down"; note: string };

export function statusLines(body: Record<string, unknown> | null): { overall: "ok" | "warn" | "down"; lines: StatusLine[] } {
  if (!body || typeof body !== "object") return { overall: "down", lines: [{ part: "Server", state: "down", note: "Doesn't answer" }] };
  const db = (body.database ?? {}) as { ok?: boolean; ms?: number };
  const mig = (body.migrations ?? {}) as { tracked?: boolean; upToDate?: boolean };
  const mail = (body.mail ?? {}) as { gmail?: boolean };
  const jobs = (body.jobs ?? {}) as { present?: boolean; waitingSeconds?: number };
  const lines: StatusLine[] = [
    { part: "Server", state: "ok", note: typeof body.version === "string" ? `Version ${body.version}` : "Answers" },
    { part: "Database", state: db.ok ? "ok" : "down", note: db.ok ? (typeof db.ms === "number" ? `Answers in ${db.ms} ms` : "Answers") : "Doesn't answer" },
  ];
  if (mig.tracked) lines.push({ part: "Schema", state: mig.upToDate === false ? "warn" : "ok", note: mig.upToDate === false ? "Migrations waiting" : "Up to date" });
  if (!body.demo) lines.push({ part: "Mail", state: mail.gmail ? "ok" : "down", note: mail.gmail ? "Gmail set up" : "No mail provider set up" });
  if (jobs.present) {
    const w = Number(jobs.waitingSeconds ?? 0);
    lines.push({ part: "AI jobs", state: w > 3600 ? "warn" : "ok", note: w > 0 ? `Oldest waiting ${Math.round(w / 60)} min` : "None waiting" });
  }
  const overall = lines.some((l) => l.state === "down") ? "down" : lines.some((l) => l.state === "warn") ? "warn" : "ok";
  return { overall, lines };
}

// STATUS_PAGE_URL: an outside status page (incident history, uptime from elsewhere) /status links to.
// Optional, public https only; not a secret.
export function statusPageUrl(env: Env): string | null {
  const raw = (env.STATUS_PAGE_URL || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}
