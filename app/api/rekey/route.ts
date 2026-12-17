import { apiError, requireEmail } from "@/lib/auth.ts";
import { q } from "@/lib/db.ts";
import { rekeyOwner } from "@/lib/stored.ts";
import { log, since } from "@/lib/log.ts";

// Re-key (docs/ROADMAP.md F.5): rewrites the signed-in owner's encrypted values with the first key in
// ENCRYPTION_KEY, and encrypts rows stored in the clear before F.5. GET only counts (values per key
// id); POST rewrites, in slices inside the time budget: run it again until it answers `done: true`.
// No UI; for rotating keys (docs/REFERENCE.md, Encryption keys).
export const maxDuration = 60;

export async function GET() {
  try {
    const owner = await requireEmail();
    return Response.json(await rekeyOwner(q, owner, { dryRun: true }));
  } catch (e) {
    return apiError(e);
  }
}

export async function POST() {
  try {
    const owner = await requireEmail();
    const t0 = Date.now();
    const r = await rekeyOwner(q, owner, { budgetMs: 45_000 });
    log.info("rekey", { owner, current: r.current, changed: r.changed, pending: r.pending, done: r.done, ms: since(t0) });
    return Response.json(r);
  } catch (e) {
    return apiError(e);
  }
}
