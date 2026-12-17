import "server-only";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import file from "#config";
import { checkConfig, isDemoEnv, resolveConfig } from "./config.ts";
import { currentEmail } from "./auth.ts";
import { edition } from "./editionserver.ts";
import { runnerSetting } from "./schedule.ts";
import { ENV_FILE, setupCode, type SetupDeps, type SetupFacts } from "./setup.ts";

// /setup's outside parts (lib/setup.ts is the logic): the facts from a fresh read of the config and
// env (so Re-check sees a changed .env.local without a restart where the dev server reloads it), the
// signed-in owner, the setup code, and .env.local in the folder the server runs from.

export function setupFacts(env = process.env): SetupFacts {
  const { config: c, checks } = resolveConfig(file, env);
  const demo = isDemoEnv(env);
  return {
    appName: c.app.name,
    several: c.tenancy === "multi",
    // What lib/google.ts sends Google as the address to come back to.
    appUrl: (env.APP_URL?.trim() || "http://localhost:3400").replace(/\/$/, ""),
    checks: [...checks, ...checkConfig(c, env)],
    engines: c.ai.engines,
    storage: c.storage.use,
    runner: runnerSetting(env, demo),
    database: env.DATABASE_URL?.trim() && !(env.VERCEL && demo) ? "postgres" : "embedded",
    demo,
    // The cloud takes sign-ups by invite (lib/edition.ts), so nobody has to be in ALLOWED_EMAILS.
    signUps: edition().signIn.signUp() !== null,
  };
}

// Kept out of the build's file tracing: only a dev server writes here (lib/setup.ts canWriteEnv),
// and tracing process.cwd() would pull the whole project into every deployed function.
const envPath = () => join(/*turbopackIgnore: true*/ process.cwd(), ENV_FILE);

export function setupDeps(): SetupDeps {
  return {
    env: process.env,
    signedIn: () => currentEmail(),
    facts: () => setupFacts(),
    code: setupCode,
    readEnvFile: async () => {
      try {
        return await readFile(envPath(), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw e;
      }
    },
    writeEnvFile: (text) => writeFile(envPath(), text, { mode: 0o600 }),
  };
}
