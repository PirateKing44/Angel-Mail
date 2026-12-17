import "server-only";
import { q } from "./db.ts";
import { draftEvent } from "./draftreceipt.ts";
import { log } from "./log.ts";

// Telemetry must never turn a delivered message into a failed send or prompt a retry.
async function record(event: ReturnType<typeof draftEvent>): Promise<void> {
  if (!event) return;
  try {
    await q(event.sql, event.params);
  } catch {
    log.warn("draft receipt unavailable", {});
  }
}

export function recordDraftSaved(owner: string, account: string, runId?: string, draftId?: string) {
  return record(draftEvent(owner, account, runId, draftId, false));
}

export function recordDraftSent(owner: string, account: string, runId?: string, draftId?: string) {
  return record(draftEvent(owner, account, runId, draftId, true));
}
