import "server-only";
import { editionModule } from "@angelmail/edition";
import { config } from "./config.ts";
import { chooseEdition, type Edition } from "./edition.ts";
import type { MigrationSet } from "./migrations.ts";
import { log } from "./log.ts";

// The edition this server runs (lib/edition.ts), made once per route bundle: the one angel.config.ts
// `edition` (or SM_EDITION) names, from the module the `@angelmail/edition` alias bundles (cloud/ when
// it is in this copy, else lib/edition-none.ts). Kept per module, not on globalThis: each route bundle
// makes its own, so the errors an edition throws are the HttpError class that bundle's apiError knows
// (state that must be shared lives on globalThis in the edition itself). Core code calls `edition()`
// and never asks which one it is.

type Chosen = ReturnType<typeof chooseEdition>;
let made: Chosen | null = null;

function chosen(): Chosen {
  if (!made) {
    made = chooseEdition(config().edition, editionModule, process.env, config().tenancy);
    if (made.edition.id !== "self-host") log.info("edition", { edition: made.edition.id });
  }
  return made;
}

export function edition(): Edition {
  return chosen().edition;
}

// The edition's migration set for migrate() (lib/db.ts): none for self-host.
export function editionMigrations(): MigrationSet[] {
  const m = edition().migrations;
  return m ? [m] : [];
}

// For the boot checklist (instrumentation.ts): why the configured edition didn't load, and the
// edition's own checks.
export function editionChecks() {
  return chosen().checks;
}
