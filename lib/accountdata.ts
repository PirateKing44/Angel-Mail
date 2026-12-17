import "server-only";
import { q } from "./db.ts";
import { allowedEmails, decryptToken, isDemo, ownerAllowed } from "./auth.ts";
import { config } from "./config.ts";
import { resetDemo } from "./demo.ts";
import { deleteAllUploads } from "./uploads.ts";
import { log, since } from "./log.ts";
import { openRow } from "./stored.ts";
import { exportNote, cleanRow, deleteOrder, deleteSql, exportSql, personalTables } from "./datamap.ts";
import { accountOf, aloneInAccount, forgetMember } from "./tenants.ts";
import { edition } from "./editionserver.ts";
import { audit, ownerActor } from "./auditlog.ts";
import { withAccount } from "./scope.ts";

// Export my data and Delete my account (roadmap F.8, docs/OPEN-SOURCE-PLAN.md 5.2), over the one table
// list in lib/datamap.ts. Neither touches the mail in Gmail: the export is what this app stores, and
// deleting removes those rows, the owner's waiting uploads and Google's permission (the refresh token
// is revoked with Google), nothing in the mailbox.

const lower = (s: string) => s.trim().toLowerCase();

// The owner's address and every inbox linked to it.
async function inboxesOf(owner: string): Promise<string[]> {
  const rows = await q<{ account_email: string }>("select account_email from account_links where owner_email = $1 order by position", [owner]);
  return [...new Set([owner, ...rows.map((r) => lower(r.account_email))])];
}

// Inboxes nobody else uses: not linked by another owner and not another owner's own address. Only
// these lose their rows and their Google token.
async function exclusiveInboxes(owner: string, inboxes: string[]): Promise<string[]> {
  const shared = await q<{ account_email: string }>("select distinct account_email from account_links where owner_email <> $1 and account_email = any($2::text[])", [owner, inboxes]);
  // Another person's own sign-in is theirs however they came in, while they may sign in (C3): never revoked or deleted here.
  const members = await q<{ owner_email: string }>("select owner_email from account_members where owner_email <> $1 and owner_email = any($2::text[])", [owner, inboxes]);
  const still: string[] = [];
  for (const m of members) if (await ownerAllowed(lower(m.owner_email))) still.push(lower(m.owner_email));
  const others = new Set([...shared.map((r) => lower(r.account_email)), ...still, ...allowedEmails().filter((e) => e !== owner)]);
  return inboxes.filter((e) => !others.has(e));
}

// The owner's account (lib/tenants.ts), and whether it is theirs alone: then the rows the account
// shares (snippets, old tracked sends with no inbox) are theirs too. When no other sign-in is a
// member (or in the demo).
async function accountScope(owner: string): Promise<{ account: string; alone: boolean }> {
  const account = await accountOf(owner);
  if (isDemo()) return { account, alone: true };
  // Others who used a server before it was one person's still own what they made.
  return { account, alone: await aloneInAccount(account) };
}

async function exists(table: string): Promise<boolean> {
  const r = await q<{ ok: boolean }>("select to_regclass($1) is not null as ok", [table]);
  return !!r[0]?.ok;
}

export type DataExport = {
  app: string;
  format: 1;
  exportedAt: string;
  owner: string;
  inboxes: string[];
  note: string;
  tables: Record<string, Record<string, unknown>[]>;
  omitted: Record<string, string[]>;
};

export async function exportOwnerData(owner: string): Promise<DataExport> {
  const t0 = Date.now();
  const inboxes = await inboxesOf(owner);
  const { account, alone } = await accountScope(owner);
  const tables: DataExport["tables"] = {};
  const omitted: DataExport["omitted"] = {};
  // The edition's own tables too (lib/edition.ts; the cloud's plan and usage), none on a self-hosted copy.
  for (const t of personalTables(edition().dataTables)) {
    if (t.omit?.length) omitted[t.table] = t.omit;
    if (!(await exists(t.table))) continue;
    const rows = await q<Record<string, unknown>>(exportSql(t), [owner, inboxes, alone, account]);
    // Mail content is stored encrypted (lib/stored.ts); the owner's own export has it readable.
    tables[t.table] = rows.map((r) => openRow(t.table, cleanRow(t, r)));
  }
  log.info("data exported", { owner, tables: Object.keys(tables).length, ms: since(t0) });
  await audit({ owner, actor: ownerActor(), action: "data.export", details: { tables: Object.keys(tables).length, inboxes: inboxes.length } });
  return { app: config().app.name, format: 1, exportedAt: new Date().toISOString(), owner, inboxes, note: exportNote(config().app.name), tables, omitted };
}

// Google: revoking the refresh token takes back the app's access to that Google account
// (https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
async function revokeGoogle(enc: string): Promise<"revoked" | "already" | "failed"> {
  try {
    const token = await decryptToken(enc);
    const r = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) return "revoked";
    // invalid_token: already revoked or expired, so there is nothing left to take back.
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    return j.error === "invalid_token" ? "already" : "failed";
  } catch (e) {
    log.error("google revoke", e);
    return "failed";
  }
}

export type Deleted = {
  demo: boolean;
  rows: Record<string, number>;
  google: { inbox: string; result: "revoked" | "already" | "failed" }[];
  kept: string[]; // inboxes another owner still uses: left as they were
  uploads: number;
};

// Every row for this owner, in children-first order. The demo only starts over.
export async function deleteOwnerData(owner: string): Promise<Deleted> {
  const t0 = Date.now();
  const demo = isDemo();
  const inboxes = await inboxesOf(owner);
  const mine = demo ? inboxes : await exclusiveInboxes(owner, inboxes);
  const { account, alone } = await accountScope(owner);
  // The edition's own first (the cloud ends the account's billing); if it refuses, nothing is deleted.
  if (!demo) await edition().onDeleteAccount(owner, account, alone);

  const google: Deleted["google"] = [];
  if (!demo && mine.length) {
    const rows = await q<{ email: string; refresh_token_enc: string }>("select email, refresh_token_enc from google_accounts where email = any($1::text[])", [mine]);
    for (const r of rows) google.push({ inbox: r.email, result: await revokeGoogle(r.refresh_token_enc) });
  }

  const uploads = await deleteAllUploads(owner).catch((e) => (log.error("upload delete", e), 0));

  const rows: Deleted["rows"] = {};
  for (const t of deleteOrder(edition().dataTables)) {
    if (!(await exists(t.table))) continue;
    const r = await q(`${deleteSql(t)} returning 1`, [owner, mine, alone, account]);
    if (r.length) rows[t.table] = r.length;
  }
  forgetMember(owner);
  if (demo) resetDemo();
  const kept = inboxes.filter((e) => !mine.includes(e));
  // The owner's activity log went with the rest; this one event stays, as the record that the
  // deletion happened (counts only), until the log's own retention takes it (lib/audit.ts).
  // Written in the account it was (the membership is gone, so it must be named).
  await withAccount(account, () =>
    audit({
      owner,
      actor: ownerActor(),
      action: "account.delete",
      details: { rows: Object.values(rows).reduce((a, b) => a + b, 0), tables: Object.keys(rows).length, inboxes: mine.length, revoked: google.filter((g) => g.result !== "failed").length, kept: kept.length },
    }),
  );
  log.info(demo ? "demo reset" : "account deleted", { owner, rows: Object.values(rows).reduce((a, b) => a + b, 0), revoked: google.filter((g) => g.result !== "failed").length, revokeFailed: google.filter((g) => g.result === "failed").length, kept: kept.length, ms: since(t0) });
  return { demo, rows, google, kept, uploads };
}
