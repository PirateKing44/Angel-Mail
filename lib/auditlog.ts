import "server-only";
import { q } from "./db.ts";
import { log } from "./log.ts";
import { namedScope, withAccount } from "./scope.ts";
import { accountOf } from "./tenants.ts";
import { INSERT_AUDIT_SQL, LIST_AUDIT_SQL, PURGE_AUDIT_SQL, actionsFor, cleanEvent, toEvent, type Actor, type AuditEvent, type AuditInput } from "./audit.ts";

// Writes and reads the audit log (lib/audit.ts). audit() is the one helper every write point calls:
// it never throws and never holds up the action it records (a failed write is logged and dropped).
// With no scope named around it (a sign-in, a callback), it writes in the owner's own account.

export async function audit(e: AuditInput): Promise<void> {
  const row = cleanEvent(e);
  if (!row) {
    log.warn("audit event refused", { action: e.action });
    return;
  }
  try {
    const write = () => q(INSERT_AUDIT_SQL, [row.owner_email, row.actor_kind, row.actor_id, row.actor_label, row.action, row.inbox, row.target, JSON.stringify(row.details)]);
    await (namedScope() ? write() : withAccount(await accountOf(row.owner_email), write));
  } catch (e2) {
    log.error("audit write", e2, { action: row.action });
  }
}

// The owner, acting in the app.
export const ownerActor = (): Actor => ({ kind: "owner" });
// An agent's token (Agent access, an OAuth connection).
export const agentActor = (tokenId: string | null | undefined, label: string | null | undefined): Actor => ({ kind: "agent", id: tokenId || null, label: label || null });

export async function listAudit(owner: string, opts: { group?: unknown; before?: unknown; limit?: number } = {}): Promise<{ events: AuditEvent[]; more: boolean }> {
  const limit = Math.min(Math.max(1, opts.limit ?? 50), 1000);
  const before = typeof opts.before === "string" && /^\d{1,18}$/.test(opts.before) ? opts.before : null;
  const rows = await q<Record<string, unknown>>(LIST_AUDIT_SQL, [owner, actionsFor(opts.group), before, limit + 1]);
  return { events: rows.slice(0, limit).map(toEvent), more: rows.length > limit };
}

// The daily `ops` task: events older than AUDIT_KEEP_DAYS.
export async function purgeAudit(): Promise<number> {
  const rows = await q(`${PURGE_AUDIT_SQL} returning 1`);
  return rows.length;
}

// A setting the owner changed: which area (mail, reminders, autotriage, signature, voice, ai), and the
// inbox when it is per inbox. Never the values.
export const auditSettings = (owner: string, area: string, inbox?: string | null) => audit({ owner, actor: ownerActor(), action: "settings.change", inbox: inbox ?? null, details: { area } });
