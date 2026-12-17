import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { APP_NAME } from "./brand.ts";

// OAuth 2.1 for the MCP endpoint (MCP authorization spec 2025-11-25), so Codex, Claude, ChatGPT and
// Hermes sign in once and keep a refresh token instead of a pasted smt_ token. Pure apart from the
// injected query runner, so the tests drive it against PGlite.
//
// A connection is a row in api_tokens (kind 'oauth'): the same label, can-send, may-do-without-asking
// and Revoke as a pasted token. Codes and tokens are stored hashed and die with that row.

export type Run = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

// "mail": read, search, triage, draft (everything a token can do). "mail.send": the client may be
// allowed to send emails the owner approved in the conversation; whether it can is their choice (can_send).
export const SCOPES = ["mail", "mail.send"] as const;
// OpenID Connect scopes, so ChatGPT can read the signed-in address from /oauth/userinfo (its plugin
// review asks for it: workspace domain checks). They name who signed in and open no mail; a client may
// ask for them or not, and a refresh may carry them either way.
export const OIDC_SCOPES = ["openid", "email"] as const;
const isOidc = (s: string) => (OIDC_SCOPES as readonly string[]).includes(s);
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_DAYS = 90; // idle limit: every refresh starts a new 90 days
export const CODE_TTL_S = 5 * 60;
// A refresh token replaced less than this long ago still works once more, so two chats refreshing at
// the same moment don't sign each other out.
export const ROTATE_GRACE_S = 60 * 60;

// Part of migration 1 (lib/migrations.ts BASELINE): don't edit; change these tables with a new migration.
export const OAUTH_SCHEMA = `
alter table api_tokens add column if not exists kind text not null default 'token';
alter table api_tokens add column if not exists client_id text;
alter table api_tokens add column if not exists client_name text not null default '';
alter table api_tokens add column if not exists scope text not null default '';
-- Off in Settings → AI connections (tokens and sign-ins alike): /mcp refuses it until it's back on.
alter table api_tokens add column if not exists paused boolean not null default false;

create table if not exists oauth_clients (
  client_id text primary key,
  client_name text not null default '',
  redirect_uris jsonb not null default '[]',
  metadata_document boolean not null default false,
  created_at timestamptz not null default now(),
  fetched_at timestamptz not null default now()
);

create table if not exists oauth_codes (
  code_hash text primary key,
  owner_email text not null,
  client_id text not null,
  client_name text not null default '',
  label text not null,
  can_send boolean not null default false,
  scope text not null default '',
  redirect_uri text not null,
  code_challenge text not null,
  resource text not null default '',
  expires_at timestamptz not null,
  used_at timestamptz
);

create table if not exists oauth_tokens (
  token_hash text primary key,
  grant_id text not null references api_tokens(id) on delete cascade,
  kind text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);
create index if not exists oauth_tokens_grant on oauth_tokens (grant_id);
`;

export const hashSecret = (t: string) => createHash("sha256").update(t).digest("hex");
const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

export class OAuthError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ---------- metadata ----------

export const mcpResource = (origin: string) => `${origin}/mcp`;
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/mcp`;

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: APP_NAME,
    resource_documentation: `${origin}/`,
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    userinfo_endpoint: `${origin}/oauth/userinfo`,
    scopes_supported: [...SCOPES, ...OIDC_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/`,
  };
}

// /.well-known/openid-configuration: the same metadata plus what OpenID Connect discovery names. No ID
// tokens are issued; the address comes from the UserInfo endpoint.
export function openidConfiguration(origin: string) {
  return { ...authorizationServerMetadata(origin), subject_types_supported: ["public"], claims_supported: ["sub", "email", "email_verified"] };
}

// What /oauth/userinfo answers for a connection: the owner's address, which Google verified at sign-in
// (lib/signin.ts admits only those), and a subject that stays the same for that address.
export function userInfo(owner: string) {
  return { sub: createHash("sha256").update(`sub:${owner.toLowerCase()}`).digest("hex"), email: owner, email_verified: true };
}

// What /mcp sends with a 401 so clients find the metadata and start signing in.
export function wwwAuthenticate(origin: string, error?: "invalid_token"): string {
  const parts = [`resource_metadata="${resourceMetadataUrl(origin)}"`, `scope="${SCOPES.join(" ")}"`];
  if (error) parts.unshift(`error="${error}"`, `error_description="The access token is invalid or expired"`);
  return `Bearer ${parts.join(", ")}`;
}

// ---------- scopes ----------

// The scopes a client asked for, limited to ours. No mail scope (or none we know) means all of them;
// the consent screen still decides whether it may send. OpenID scopes asked for are kept after them.
export function requestedScopes(scope: string | null | undefined): string[] {
  const asked = String(scope || "").split(/\s+/).filter(Boolean);
  const known = SCOPES.filter((s) => asked.includes(s));
  const mail = known.length ? (known.includes("mail") ? known : ["mail", ...known]) : [...SCOPES];
  return [...mail, ...OIDC_SCOPES.filter((s) => asked.includes(s))];
}

// The scope a connection's tokens carry: mail, plus mail.send only when the client asked for it and
// the owner allows it to send, plus the OpenID scopes it asked for.
export function grantedScope(ceiling: string, canSend: boolean): string {
  const asked = ceiling.split(" ");
  const mail = canSend && asked.includes("mail.send") ? ["mail", "mail.send"] : ["mail"];
  return [...mail, ...OIDC_SCOPES.filter((s) => asked.includes(s))].join(" ");
}

export const scopeCanSend = (granted: string) => granted.split(" ").includes("mail.send");

// ---------- redirect URIs and resource ----------

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Where a sign-in may send its code. Only the apps the owner uses get to sign in (roadmap UI.15);
// every other app connects with a token the owner makes in Settings → AI connections.
//   loopback  http on this computer, any port (Codex, Claude Code, Gemini CLI, Hermes, VS Code). The
//             code never leaves the owner's own computer, so a link someone sends can't collect it.
//   app       a known editor's own scheme on this device (APP_SCHEMES: cursor://, vscode://…). No
//             other scheme: an app can claim any name it likes, and javascript: or data: would run.
//   known     https on a known host (DEFAULT_REDIRECT_HOSTS: Claude, ChatGPT, Grok, Cursor, VS Code).
//             Never the site of a client's own metadata document: anyone can publish one.
// Any other callback is refused, so nobody can register their own site and phish a Connect click.
// OAUTH_REDIRECT_HOSTS (comma-separated) replaces the list of hosts.
export type RedirectKind = "loopback" | "app" | "known";

export const DEFAULT_REDIRECT_HOSTS = [
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "chat.openai.com",
  "grok.com",
  "cursor.com",
  "www.cursor.com",
  "vscode.dev",
  "insiders.vscode.dev",
];

// Editors that sign in through their own scheme (Cursor's desktop app, VS Code and its forks).
export const APP_SCHEMES = ["cursor", "vscode", "vscode-insiders", "windsurf"];

export function redirectHosts(env: string | undefined = process.env.OAUTH_REDIRECT_HOSTS): string[] {
  const list = String(env || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? list : DEFAULT_REDIRECT_HOSTS;
}

export type RedirectPolicy = { hosts: string[]; schemes: string[] };
export const redirectPolicy = (): RedirectPolicy => ({ hosts: redirectHosts(), schemes: APP_SCHEMES });

// What kind of address a callback is, or null when it is never allowed.
export function redirectKind(raw: unknown, policy: RedirectPolicy = redirectPolicy()): RedirectKind | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hash || u.username || u.password) return null;
  const scheme = u.protocol.replace(/:$/, "").toLowerCase();
  if (scheme === "http") return LOOPBACK.has(u.hostname) ? "loopback" : null;
  if (scheme === "https") return policy.hosts.includes(u.hostname.toLowerCase()) ? "known" : null;
  return policy.schemes.includes(scheme) ? "app" : null;
}

// Well-formed and allowed (any kind). Never fragments or user info.
export function validRedirectUri(raw: unknown, policy: RedirectPolicy = redirectPolicy()): boolean {
  return redirectKind(raw, policy) !== null;
}

// Exact match, except loopback addresses (RFC 8252 §7.3): any port, and the path may go deeper than
// the registered one (Codex registers http://127.0.0.1/callback and adds a port and a callback id).
export function redirectMatches(registered: string[], given: string, policy: RedirectPolicy = redirectPolicy()): boolean {
  if (!validRedirectUri(given, policy)) return false;
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (g.protocol !== "http:" || !LOOPBACK.has(g.hostname) || g.hash || g.username || g.password) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      if (u.protocol !== "http:" || u.hostname !== g.hostname) return false;
      const base = u.pathname.replace(/\/$/, "");
      return g.pathname === u.pathname || g.pathname === base || g.pathname.startsWith(`${base}/`);
    } catch {
      return false;
    }
  });
}

// RFC 8707: a resource, when given, must be this server's MCP endpoint (or the server itself).
export function resourceOk(resource: string | null | undefined, origin: string): boolean {
  if (!resource) return true;
  const r = resource.replace(/\/+$/, "");
  return r === mcpResource(origin) || r === origin;
}

// ---------- PKCE ----------

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function pkceOk(verifier: string | null | undefined, challenge: string): boolean {
  if (!verifier || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(pkceChallenge(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- clients ----------

export type Client = { clientId: string; clientName: string; redirectUris: string[]; metadataDocument: boolean };

const clientOf = (r: { client_id: string; client_name: string; redirect_uris: unknown; metadata_document: boolean }): Client => ({
  clientId: r.client_id,
  clientName: r.client_name,
  redirectUris: (typeof r.redirect_uris === "string" ? JSON.parse(r.redirect_uris) : r.redirect_uris) as string[],
  metadataDocument: !!r.metadata_document,
});

const cleanName = (v: unknown) =>
  String(typeof v === "string" ? v : "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 80);

// Dynamic client registration (RFC 7591). Public clients only: no secret is issued; PKCE protects
// the code. Anyone can register, but nothing happens until the owner approves on the consent screen.
// A client may list callbacks we never send to (an unknown site or scheme, plain http off this
// computer): those are left out, as for a metadata document, and only a list with none we accept is
// refused. An app that can't sign in this way connects with a token instead.
export async function registerClient(run: Run, body: Record<string, unknown>) {
  const given = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  const uris = given.filter((u) => validRedirectUri(u)) as string[];
  if (!uris.length || given.length > 10)
    throw new OAuthError("invalid_redirect_uri", `${APP_NAME} accepts sign-ins only from Claude, ChatGPT, Grok, Cursor, VS Code and apps on this computer (loopback), at most 10 redirect_uris. For any other app, make a token in ${APP_NAME} → Settings → AI connections and send it as Authorization: Bearer <token>`);
  const grants = Array.isArray(body.grant_types) ? body.grant_types.map(String) : ["authorization_code"];
  if (!grants.includes("authorization_code")) throw new OAuthError("invalid_client_metadata", "grant_types must include authorization_code");
  const clientId = secret("smc_").slice(0, 36);
  const name = cleanName(body.client_name);
  // Registrations nobody finished signing in with are dropped after a week.
  await run(
    `delete from oauth_clients where metadata_document = false and created_at < now() - interval '7 days'
       and not exists (select 1 from api_tokens t where t.client_id = oauth_clients.client_id)`,
  );
  await run("insert into oauth_clients (client_id, client_name, redirect_uris) values ($1, $2, $3::jsonb)", [clientId, name, JSON.stringify(uris)]);
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name || undefined,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export const isMetadataUrl = (clientId: string) => /^https:\/\/[^/]+\/./.test(clientId);

// A client_id that is an https URL is a Client ID Metadata Document (what Codex and Claude prefer):
// the document at that URL names the client and its redirect URIs. Kept for a day.
export async function findClient(run: Run, clientId: string, fetchJson: (url: string) => Promise<unknown>): Promise<Client | null> {
  if (!clientId || clientId.length > 500) return null;
  const rows = await run<{ client_id: string; client_name: string; redirect_uris: unknown; metadata_document: boolean; fresh: boolean }>(
    "select client_id, client_name, redirect_uris, metadata_document, fetched_at > now() - interval '1 day' as fresh from oauth_clients where client_id = $1",
    [clientId],
  );
  if (rows[0] && (!rows[0].metadata_document || rows[0].fresh)) return clientOf(rows[0]);
  if (!isMetadataUrl(clientId)) return null;
  const doc = (await fetchJson(clientId).catch(() => null)) as Record<string, unknown> | null;
  if (!doc || doc.client_id !== clientId) return rows[0] ? clientOf(rows[0]) : null;
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u) => validRedirectUri(u)).slice(0, 10) : [];
  if (!uris.length) return null;
  const name = cleanName(doc.client_name);
  await run(
    `insert into oauth_clients (client_id, client_name, redirect_uris, metadata_document) values ($1, $2, $3::jsonb, true)
     on conflict (client_id) do update set client_name = excluded.client_name, redirect_uris = excluded.redirect_uris, fetched_at = now()`,
    [clientId, name, JSON.stringify(uris)],
  );
  return { clientId, clientName: name, redirectUris: uris as string[], metadataDocument: true };
}

// ---------- authorization request ----------

export type AuthRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope: string; // the ceiling: what the client asked for, limited to ours
  resource: string;
  // Where the code goes (redirectKind), for the consent page and the log.
  redirectKind: RedirectKind;
};

// What the authorize page says when it refuses: the way in for an app that can't sign in is a token.
const TOKEN_WAY = `If you use this app with ${APP_NAME}, make a token for it in ${APP_NAME} → Settings → AI connections → Any other MCP client and put it in the app's settings instead.`;
export const NOT_REGISTERED = `This app isn't registered with ${APP_NAME}. If you started this in Claude, ChatGPT, Grok, Cursor or VS Code, start the connection again from there. ${TOKEN_WAY}`;
export const NOT_ALLOWED = `${APP_NAME} connects by sign-in only to Claude, ChatGPT, Grok, Cursor, VS Code and apps on this computer, and this app asked to return somewhere else. If someone sent you this link, close this page. ${TOKEN_WAY}`;

// Checks an /oauth/authorize request. `redirect` is false when the error must be shown on the page
// (unknown client or redirect URI: never send the browser somewhere unverified).
export async function checkAuthorize(
  run: Run,
  p: URLSearchParams,
  origin: string,
  fetchJson: (url: string) => Promise<unknown>,
): Promise<{ ok: true; req: AuthRequest } | { ok: false; redirect: false; message: string } | { ok: false; redirect: true; to: string }> {
  const clientId = p.get("client_id") || "";
  // A client_id we never issued or fetched is refused: an app with a fixed id that doesn't register
  // (Uriel's kind) connects with a token instead.
  const client = await findClient(run, clientId, fetchJson);
  if (!client) return { ok: false, redirect: false, message: NOT_REGISTERED };
  const policy = redirectPolicy();
  const redirectUri = p.get("redirect_uri") || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri, policy))
    return { ok: false, redirect: false, message: NOT_ALLOWED };
  const redirectKindOf = redirectKind(redirectUri, policy)!;
  const state = p.get("state") || "";
  const fail = (error: string, description: string) => ({ ok: false as const, redirect: true as const, to: errorRedirect(redirectUri, error, description, state, origin) });
  if (p.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
  const codeChallenge = p.get("code_challenge") || "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || (p.get("code_challenge_method") || "") !== "S256")
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  const resource = p.get("resource") || "";
  if (!resourceOk(resource, origin)) return fail("invalid_target", "Unknown resource");
  return {
    ok: true,
    req: { clientId, clientName: client.clientName, redirectUri, state, codeChallenge, scope: requestedScopes(p.get("scope")).join(" "), resource, redirectKind: redirectKindOf },
  };
}

export function withParams(uri: string, params: Record<string, string>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

export const errorRedirect = (redirectUri: string, error: string, description: string, state: string, origin: string) =>
  withParams(redirectUri, { error, error_description: description, state, iss: origin });

// The owner approved: a single-use code bound to the client, redirect URI and PKCE challenge.
export async function issueCode(run: Run, owner: string, req: AuthRequest, label: string, canSend: boolean): Promise<string> {
  const code = secret("smo_");
  await run(
    `insert into oauth_codes (code_hash, owner_email, client_id, client_name, label, can_send, scope, redirect_uri, code_challenge, resource, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + ($11::text || ' seconds')::interval)`,
    [hashSecret(code), owner, req.clientId, req.clientName, label, canSend && req.scope.includes("mail.send"), req.scope, req.redirectUri, req.codeChallenge, req.resource, String(CODE_TTL_S)],
  );
  await run("delete from oauth_codes where expires_at < now() - interval '1 day'");
  return code;
}

// ---------- tokens ----------

export type TokenResponse = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };

type GrantRow = { id: string; client_id: string; can_send: boolean; scope: string };

async function issueTokens(run: Run, grant: GrantRow): Promise<TokenResponse> {
  const access = secret("sma_");
  const refresh = secret("smr_");
  await run(
    `insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values
       ($1, $3, 'access', now() + ($4::text || ' seconds')::interval),
       ($2, $3, 'refresh', now() + ($5::text || ' days')::interval)`,
    [hashSecret(access), hashSecret(refresh), grant.id, String(ACCESS_TTL_S), String(REFRESH_TTL_DAYS)],
  );
  await run("delete from oauth_tokens where grant_id = $1 and expires_at < now()", [grant.id]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: grantedScope(grant.scope, grant.can_send) };
}

// grant_type=authorization_code. The code is claimed with one conditional update, so it works once.
export async function exchangeCode(
  run: Run,
  f: { code?: string; client_id?: string; redirect_uri?: string; code_verifier?: string; resource?: string },
  origin: string,
): Promise<TokenResponse> {
  if (!f.code || !f.client_id) throw new OAuthError("invalid_request", "code and client_id are required");
  const rows = await run<{
    owner_email: string;
    client_id: string;
    client_name: string;
    label: string;
    can_send: boolean;
    scope: string;
    redirect_uri: string;
    code_challenge: string;
    resource: string;
  }>("update oauth_codes set used_at = now() where code_hash = $1 and used_at is null and expires_at > now() returning *", [hashSecret(f.code)]);
  const c = rows[0];
  if (!c) throw new OAuthError("invalid_grant", "The code is invalid, expired or already used");
  if (c.client_id !== f.client_id) throw new OAuthError("invalid_grant", "The code was issued to another client");
  if (f.redirect_uri !== undefined && f.redirect_uri !== c.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri does not match");
  if (!pkceOk(f.code_verifier, c.code_challenge)) throw new OAuthError("invalid_grant", "PKCE verification failed");
  if (!resourceOk(f.resource, origin)) throw new OAuthError("invalid_target", "Unknown resource");
  // Signing the same app in again under the same name updates that connection; another name (Codex on
  // one Mac next to Codex on another) is a connection of its own.
  const existing = await run<GrantRow>(
    "update api_tokens set can_send = $4, scope = $5, client_name = $6 where owner_email = $1 and client_id = $2 and label = $3 and kind = 'oauth' returning id, client_id, can_send, scope",
    [c.owner_email, c.client_id, c.label, c.can_send, c.scope, c.client_name],
  );
  let grant = existing[0];
  if (!grant) {
    const id = randomBytes(6).toString("hex");
    // token_hash is unique and required; an OAuth connection has no pasted token, so it gets an
    // unguessable placeholder that no bearer can ever hash to (static tokens start with smt_).
    await run(
      `insert into api_tokens (id, owner_email, label, token_hash, can_send, kind, client_id, client_name, scope)
       values ($1, $2, $3, $4, $5, 'oauth', $6, $7, $8)`,
      [id, c.owner_email, c.label, `oauth:${hashSecret(secret(""))}`, c.can_send, c.client_id, c.client_name, c.scope],
    );
    grant = { id, client_id: c.client_id, can_send: c.can_send, scope: c.scope };
  }
  return issueTokens(run, grant);
}

// Who a token request is for, and in which account: its code's owner, or its refresh token's
// connection's (roadmap F.4). Null when neither is known; the exchange then refuses it.
export async function grantFor(run: Run, f: { grant_type?: string; code?: string; refresh_token?: string }): Promise<{ owner: string; account: string } | null> {
  type Row = { owner_email: string; account_id: string };
  let rows: Row[] = [];
  if (f.grant_type === "authorization_code" && f.code) rows = await run<Row>("select owner_email, account_id from oauth_codes where code_hash = $1", [hashSecret(f.code)]);
  if (f.grant_type === "refresh_token" && f.refresh_token)
    rows = await run<Row>("select g.owner_email, g.account_id from oauth_tokens t join api_tokens g on g.id = t.grant_id where t.token_hash = $1 and t.kind = 'refresh'", [hashSecret(f.refresh_token)]);
  return rows[0] ? { owner: rows[0].owner_email, account: rows[0].account_id } : null;
}

// grant_type=refresh_token. Each refresh replaces the refresh token (OAuth 2.1 for public clients);
// the replaced one keeps working for ROTATE_GRACE_S. A scope may only narrow, never widen.
export async function refreshTokens(run: Run, f: { refresh_token?: string; client_id?: string; scope?: string }): Promise<TokenResponse> {
  if (!f.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
  const rows = await run<{ grant_id: string }>(
    `update oauth_tokens set rotated_at = coalesce(rotated_at, now())
     where token_hash = $1 and kind = 'refresh' and expires_at > now()
       and (rotated_at is null or rotated_at > now() - ($2::text || ' seconds')::interval)
     returning grant_id`,
    [hashSecret(f.refresh_token), String(ROTATE_GRACE_S)],
  );
  if (!rows[0]) throw new OAuthError("invalid_grant", "The refresh token is invalid, expired or revoked");
  const grants = await run<GrantRow>("select id, client_id, can_send, scope from api_tokens where id = $1 and kind = 'oauth'", [rows[0].grant_id]);
  const grant = grants[0];
  if (!grant) throw new OAuthError("invalid_grant", "This connection was removed");
  if (f.client_id && f.client_id !== grant.client_id) throw new OAuthError("invalid_grant", "The refresh token was issued to another client");
  // OpenID scopes open no mail, so asking for them on a refresh is never a widening, and a refresh that
  // names only them leaves the mail scopes as they were.
  const askedMail = String(f.scope || "").split(/\s+/).filter((s) => s && !isOidc(s));
  if (askedMail.length) {
    const asked = askedMail;
    const allowed = grantedScope(grant.scope, grant.can_send).split(" ");
    if (asked.some((s) => !allowed.includes(s))) throw new OAuthError("invalid_scope", "A refresh can't add scopes");
    if (!asked.includes("mail.send")) grant.can_send = false;
  }
  await run("update api_tokens set last_used_at = now() where id = $1", [grant.id]);
  return issueTokens(run, grant);
}

// RFC 7009. Revoking either token ends the whole connection (it disappears from Agent access);
// unknown tokens are not an error.
export async function revokeToken(run: Run, token: string): Promise<void> {
  if (!token) return;
  await run("delete from api_tokens where kind = 'oauth' and id in (select grant_id from oauth_tokens where token_hash = $1)", [hashSecret(token)]);
}

// /mcp: who an access token belongs to, with the connection's current permissions.
export async function accessTokenOwner(run: Run, bearer: string) {
  if (!bearer.startsWith("sma_")) return null;
  const rows = await run<{ id: string; owner_email: string; account_id: string; label: string; can_send: boolean; may_act: unknown; scope: string; paused: boolean }>(
    `select g.id, g.owner_email, g.account_id, g.label, g.can_send, g.may_act, g.scope, g.paused from oauth_tokens t join api_tokens g on g.id = t.grant_id
     where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now()`,
    [hashSecret(bearer)],
  );
  const g = rows[0];
  if (!g) return null;
  return { tokenId: g.id, owner: g.owner_email, account: g.account_id, label: g.label, canSend: scopeCanSend(grantedScope(g.scope, !!g.can_send)), mayAct: g.may_act, paused: !!g.paused };
}

// The name the consent screen suggests, from what the client calls itself.
// Grok Bot signs in as "Cursor" (Cursor's client), so its callback tells it apart.
export function suggestLabel(clientName: string, clientId: string, redirectUri = ""): string {
  const s = `${clientName} ${clientId}`;
  if (/grok/i.test(s) || /^https:\/\/(grok\.com|www\.cursor\.com\/bot)\//i.test(redirectUri)) return "Grok Bot";
  if (/uriel|aionui/i.test(s)) return "Uriel";
  if (/codex/i.test(s)) return "Codex";
  if (/chatgpt|openai/i.test(s)) return "ChatGPT";
  if (/claude|anthropic/i.test(s)) return "Claude";
  if (/hermes|nous/i.test(s)) return "Hermes";
  if (/cursor/i.test(s)) return "Cursor";
  return clientName || "Agent";
}
