import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { q } from "./db.ts";
import { cleanPermissions, type Permission } from "./propose.ts";
import { accessTokenOwner } from "./oauth.ts";
import { asSystem } from "./scope.ts";
import { allowList, isDemo, ownerAllowed } from "./auth.ts";
import { edition } from "./editionserver.ts";
import { log } from "./log.ts";
import { config } from "./config.ts";
import { hasAnyone } from "./signin.ts";
import { BACK_TOKENS_SQL, EXPIRE_CODES_SQL, EXPIRE_TOKENS_SQL, OUT_TOKENS_SQL } from "./mailboxes.ts";
import { audit, ownerActor } from "./auditlog.ts";

// Personal access tokens for agents (Claude, Codex) using the MCP endpoint. Only a hash is stored;
// the token is shown once when created. Connections made by signing in (OAuth, lib/oauth.ts) are rows
// here too (kind 'oauth'), so they share the label, permissions and Revoke. Creating, changing and
// revoking one is an audit event (lib/audit.ts), naming the token by id and label, never its value.

type Changed = { label: string; kind: string };
// The token a change touched, as the audit log names it.
const tokenEvent = (owner: string, action: "token.revoke" | "token.pause" | "token.resume" | "token.change" | "worker.revoke", id: string, r: Changed, details: Record<string, unknown> = {}) =>
  audit({ owner, actor: ownerActor(), action, target: id, details: { kind: r.kind || "token", ...details } });

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

// canSend: the agent may send a request you approved in chat (see send_approved_email). Off by default.
export async function createToken(owner: string, label: string, canSend = false): Promise<{ id: string; token: string }> {
  const id = randomBytes(6).toString("hex");
  const token = `smt_${randomBytes(30).toString("base64url")}`;
  await q("insert into api_tokens (id, owner_email, label, token_hash, can_send) values ($1, $2, $3, $4, $5)", [
    id,
    owner,
    label.trim().slice(0, 60) || "Agent",
    hash(token),
    canSend,
  ]);
  await audit({ owner, actor: ownerActor(), action: "token.create", target: id, details: { kind: "token", canSend } });
  return { id, token };
}

export async function listTokens(owner: string) {
  const rows = await q<{
    id: string;
    label: string;
    can_send: boolean;
    may_act: unknown;
    kind: string;
    client_name: string;
    scope: string;
    paused: boolean;
    created_at: string | Date;
    last_used_at: string | Date | null;
  }>(
    "select id, label, can_send, may_act, kind, client_name, scope, paused, created_at, last_used_at from api_tokens where owner_email = $1 and kind <> 'worker' order by created_at desc",
    [owner],
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    kind: r.kind === "oauth" ? ("oauth" as const) : ("token" as const),
    clientName: r.client_name || "",
    // A signed-in app that didn't ask for mail.send can't be allowed to send; it has to reconnect.
    sendAllowed: r.kind !== "oauth" || String(r.scope).split(" ").includes("mail.send"),
    canSend: !!r.can_send,
    paused: !!r.paused,
    mayAct: cleanPermissions(typeof r.may_act === "string" ? JSON.parse(r.may_act) : r.may_act),
    createdAt: new Date(r.created_at).getTime(),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).getTime() : null,
  }));
}

export async function setCanSend(owner: string, id: string, canSend: boolean): Promise<void> {
  const r = await q<Changed>("update api_tokens set can_send = $3 where owner_email = $1 and id = $2 returning label, kind", [owner, id, canSend]);
  if (r[0]) await tokenEvent(owner, "token.change", id, r[0], { canSend });
}

// Off/on in Settings → AI connections. Off keeps the connection (and the agent's setup) but /mcp
// refuses it, so turning it back on needs no new sign-in.
export async function setPaused(owner: string, id: string, paused: boolean): Promise<void> {
  const r = await q<Changed>("update api_tokens set paused = $3 where owner_email = $1 and id = $2 returning label, kind", [owner, id, paused]);
  if (r[0]) await tokenEvent(owner, paused ? "token.pause" : "token.resume", id, r[0]);
}

// What this agent may do in the inbox without asking (agent proposals). Default: nothing.
export async function setMayAct(owner: string, id: string, mayAct: Permission[]): Promise<void> {
  const allowed = cleanPermissions(mayAct);
  const r = await q<Changed>("update api_tokens set may_act = $3::jsonb where owner_email = $1 and id = $2 returning label, kind", [owner, id, JSON.stringify(allowed)]);
  if (r[0]) await tokenEvent(owner, "token.change", id, r[0], { items: allowed.length });
}

export async function revokeToken(owner: string, id: string): Promise<void> {
  const r = await q<Changed>("delete from api_tokens where owner_email = $1 and id = $2 returning label, kind", [owner, id]);
  if (r[0]) await tokenEvent(owner, r[0].kind === "worker" ? "worker.revoke" : "token.revoke", id, r[0]);
}

// Returns the owner, token id and label for a bearer token, or null. `paused` connections are
// returned (not null) so /mcp can say it's switched off instead of asking the app to sign in again.
// Pasted tokens start with smt_, OAuth access tokens with sma_. A worker's token (smw_) is never one.
// Looked up by hash across accounts (lib/scope.ts); `account` is the one the caller then works in.
export function tokenOwner(bearer: string): Promise<{ owner: string; account: string; tokenId: string; label: string; canSend: boolean; mayAct: Permission[]; paused: boolean } | null> {
  return asSystem("token lookup", async () => {
    const t = await findToken(bearer);
    // A removed user's tokens stop the moment they are removed (C18); expireRemoved then deletes them.
    return t && (await ownerAllowed(t.owner)) ? t : null;
  });
}

async function findToken(bearer: string) {
  if (bearer.startsWith("sma_")) {
    const o = await accessTokenOwner(q, bearer);
    if (!o) return null;
    if (!o.paused) await q("update api_tokens set last_used_at = now() where id = $1", [o.tokenId]).catch(() => undefined);
    return { ...o, mayAct: cleanPermissions(typeof o.mayAct === "string" ? JSON.parse(o.mayAct) : o.mayAct) };
  }
  if (!bearer.startsWith("smt_")) return null;
  const rows = await q<{ id: string; owner_email: string; account_id: string; label: string; can_send: boolean; may_act: unknown; paused: boolean }>(
    "select id, owner_email, account_id, label, can_send, may_act, paused from api_tokens where token_hash = $1 and kind <> 'worker'",
    [hash(bearer)],
  );
  if (!rows[0]) return null;
  if (!rows[0].paused) await q("update api_tokens set last_used_at = now() where id = $1", [rows[0].id]).catch(() => undefined);
  const may = rows[0].may_act;
  return { owner: rows[0].owner_email, account: rows[0].account_id, tokenId: rows[0].id, label: rows[0].label, canSend: !!rows[0].can_send, mayAct: cleanPermissions(typeof may === "string" ? JSON.parse(may) : may), paused: !!rows[0].paused };
}

// A worker's token (smw_, kind 'worker'; lib/workers.ts): it may claim its owner's AI jobs and post
// their results, nothing else. It can't call MCP tools, read mail or send.
export async function createWorkerToken(owner: string, label: string): Promise<{ id: string; token: string }> {
  const id = randomBytes(6).toString("hex");
  const token = `smw_${randomBytes(30).toString("base64url")}`;
  await q("insert into api_tokens (id, owner_email, label, token_hash, kind) values ($1, $2, $3, $4, 'worker')", [id, owner, label.trim().slice(0, 60) || "Worker", hash(token)]);
  await audit({ owner, actor: ownerActor(), action: "worker.create", target: id, details: { kind: "worker" } });
  return { id, token };
}

// The worker a bearer token belongs to, or null. Checking in counts as being seen.
// Looked up by hash across accounts; `account` is the worker's owner's.
export async function workerFor(bearer: string): Promise<{ owner: string; account: string; workerId: string; label: string; enabled: boolean } | null> {
  if (!bearer.startsWith("smw_")) return null;
  const rows = await asSystem("worker lookup", () =>
    q<{ id: string; owner_email: string; account_id: string; label: string; worker_enabled: boolean }>(
      "update api_tokens set last_used_at = now() where token_hash = $1 and kind = 'worker' returning id, owner_email, account_id, label, worker_enabled",
      [hash(bearer)],
    ),
  );
  if (!rows[0] || !(await ownerAllowed(rows[0].owner_email))) return null;
  return rows[0] ? { owner: rows[0].owner_email, account: rows[0].account_id, workerId: rows[0].id, label: rows[0].label, enabled: !!rows[0].worker_enabled } : null;
}

// Tokens expire when their user is removed (C18). They are refused from that moment (above); the daily ops
// task then deletes the connections of anyone who has been out for REMOVED_DAYS, and their unused sign-in
// codes at once. It does nothing when the server's own settings are the reason nobody is let in: the
// configured edition isn't the one running, or no one at all is allowed.
export async function expireRemoved(): Promise<{ expiredTokens: number }> {
  const ed = edition();
  if (isDemo() || ed.id !== config().edition || (ed.id !== "self-host" && config().tenancy !== "multi") || (ed.id === "self-host" && !hasAnyone(allowList()))) return { expiredTokens: 0 };
  const owners = (await q<{ owner_email: string }>("select owner_email from api_tokens union select owner_email from oauth_codes")).map((r) => r.owner_email);
  const gone: string[] = [];
  for (const o of owners) if (!(await ownerAllowed(o))) gone.push(o);
  // Everyone at once is a setting that went wrong, not people who were removed.
  if (owners.length > 1 && gone.length === owners.length) {
    log.warn("removed users: nobody is let in, so nothing is deleted", { users: gone.length });
    return { expiredTokens: 0 };
  }
  await q(BACK_TOKENS_SQL, [gone]);
  if (!gone.length) return { expiredTokens: 0 };
  await q(OUT_TOKENS_SQL, [gone]);
  await q(EXPIRE_CODES_SQL, [gone]);
  const n = (await q(EXPIRE_TOKENS_SQL, [gone])).length;
  if (n) log.info("tokens of removed users deleted", { users: gone.length, tokens: n });
  return { expiredTokens: n };
}
