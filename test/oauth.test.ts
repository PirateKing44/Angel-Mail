import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { tenantSql } from "../lib/tenancy.ts";
import {
  OAUTH_SCHEMA,
  OAuthError,
  accessTokenOwner,
  grantFor,
  authorizationServerMetadata,
  checkAuthorize,
  exchangeCode,
  findClient,
  grantedScope,
  hashSecret,
  issueCode,
  pkceChallenge,
  pkceOk,
  protectedResourceMetadata,
  redirectMatches,
  refreshTokens,
  registerClient,
  requestedScopes,
  resourceOk,
  revokeToken,
  suggestLabel,
  validRedirectUri,
  redirectHosts,
  redirectKind,
  redirectPolicy,
  APP_SCHEMES,
  NOT_REGISTERED,
  wwwAuthenticate,
  openidConfiguration,
  userInfo,
  type AuthRequest,
  type Run,
} from "../lib/oauth.ts";

const ORIGIN = "https://mail.example.com";
const OWNER = "alex@example.com";
const CODEX_DOC = "https://chatgpt.com/oauth/codex/client.json";

// api_tokens as lib/db.ts makes it (with the proposals column), then the OAuth tables, then the
// account column every table has (lib/tenancy.ts).
const SCHEMA = `
create table api_tokens (
  id text primary key, owner_email text not null, label text not null, token_hash text not null unique,
  created_at timestamptz not null default now(), last_used_at timestamptz,
  can_send boolean not null default false, may_act jsonb not null default '[]'
);
${OAUTH_SCHEMA}
${tenantSql("api_tokens")}
${tenantSql("oauth_codes")}
${tenantSql("oauth_tokens")}`;

async function db(): Promise<{ run: Run; pg: PGlite }> {
  const pg = new PGlite();
  await pg.exec(SCHEMA);
  const run = (async (text: string, params: unknown[] = []) => (await pg.query(text, params)).rows) as Run;
  return { run, pg };
}

const noFetch = async () => {
  throw new Error("no network in tests");
};
const codexDoc = async (url: string) => ({
  client_id: url,
  client_name: "Codex",
  redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"],
  token_endpoint_auth_method: "none",
});

const verifier = () => randomBytes(32).toString("base64url");

function authParams(over: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: "code",
    code_challenge_method: "S256",
    state: "st8",
    resource: `${ORIGIN}/mcp`,
    ...over,
  });
}

// Registers a client, checks an authorize request, approves it and exchanges the code.
async function connect(run: Run, opts: { canSend?: boolean; scope?: string; label?: string } = {}) {
  const reg = await registerClient(run, { client_name: "Claude Code", redirect_uris: ["http://localhost:53682/callback"] });
  const v = verifier();
  const checked = await checkAuthorize(
    run,
    authParams({ client_id: reg.client_id, redirect_uri: "http://localhost:53682/callback", code_challenge: pkceChallenge(v), ...(opts.scope ? { scope: opts.scope } : {}) }),
    ORIGIN,
    noFetch,
  );
  assert.ok(checked.ok);
  const code = await issueCode(run, OWNER, checked.req, opts.label || "Claude", opts.canSend ?? false);
  const tokens = await exchangeCode(run, { code, client_id: reg.client_id, redirect_uri: "http://localhost:53682/callback", code_verifier: v, resource: `${ORIGIN}/mcp` }, ORIGIN);
  return { reg, tokens, code, v };
}

const rejects = async (p: Promise<unknown>, code: string) => {
  await assert.rejects(p, (e: unknown) => e instanceof OAuthError && e.code === code);
};

test("metadata points clients from /mcp to the sign-in endpoints", () => {
  const pr = protectedResourceMetadata(ORIGIN);
  assert.equal(pr.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(pr.authorization_servers, [ORIGIN]);
  const as = authorizationServerMetadata(ORIGIN);
  assert.equal(as.issuer, ORIGIN);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.ok(as.grant_types_supported.includes("refresh_token"));
  assert.equal(as.registration_endpoint, `${ORIGIN}/oauth/register`);
  assert.equal(as.client_id_metadata_document_supported, true);
  const h = wwwAuthenticate(ORIGIN);
  assert.match(h, /^Bearer resource_metadata="https:\/\/mail\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(wwwAuthenticate(ORIGIN, "invalid_token"), /error="invalid_token"/);
});

test("PKCE: S256 only, verifier must match", () => {
  const v = verifier();
  const c = pkceChallenge(v);
  assert.ok(pkceOk(v, c));
  assert.ok(!pkceOk(verifier(), c));
  assert.ok(!pkceOk("short", c));
  assert.ok(!pkceOk(undefined, c));
  // RFC 7636 appendix B
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("redirect URIs: this computer, known editors' schemes and known hosts; nobody else's site or app", () => {
  const policy = { hosts: redirectHosts(""), schemes: APP_SCHEMES };
  for (const ok of ["https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector_platform_oauth_redirect", "http://127.0.0.1/callback", "http://localhost:3000/cb"])
    assert.ok(validRedirectUri(ok, policy), ok);
  for (const bad of ["https://evil.com/cb", "https://claude.ai.evil.com/cb", "http://evil.com/cb", "javascript:alert(1)", "data:text/html,x", "https://claude.ai/cb#frag", "not a url", "file:///etc/passwd", "https://user:pw@claude.ai/cb", "vbscript:x", "blob:https://x/1", "ws://127.0.0.1/cb", "intent://x#Intent;end"])
    assert.ok(!validRedirectUri(bad, policy), bad);
  // Kinds: what the consent page shows. Grok's connectors and Grok Bot (Cursor's client:
  // https://cursor.com/oauth/mcp-client.json) and VS Code are known; Cursor's desktop callback is an app.
  assert.equal(redirectKind("http://127.0.0.1:8787/callback", policy), "loopback");
  for (const known of ["https://grok.com/connectors-oauth-exchange-code/", "https://www.cursor.com/bot/mcp/oauth/callback", "https://cursor.com/x", "https://vscode.dev/redirect"]) assert.equal(redirectKind(known, policy), "known", known);
  for (const app of ["cursor://anysphere.cursor-mcp/oauth/callback", "vscode://vscode.github-authentication/did-authenticate", "vscode-insiders://x/cb", "windsurf://codeium.windsurf/cb"]) assert.equal(redirectKind(app, policy), "app", app);
  // Any other site or app scheme is refused, look-alikes included: those apps connect with a token.
  for (const no of ["https://grok.com.evil.com/cb", "https://cursor.com.evil.com/cb", "https://www.perplexity.ai/rest/oauth/cb", "com.example.app:/oauth2redirect", "evil://cb", "cursorx://cb"]) assert.equal(redirectKind(no, policy), null, no);
  // OAUTH_REDIRECT_HOSTS replaces the hosts (this computer and the editors' schemes stay).
  const own = { hosts: redirectHosts("x.dev"), schemes: APP_SCHEMES };
  assert.equal(redirectKind("https://x.dev/cb", own), "known");
  assert.equal(redirectKind("https://claude.ai/cb", own), null);
  assert.equal(redirectKind("cursor://anysphere.cursor-mcp/oauth/callback", own), "app");
  assert.deepEqual(redirectPolicy().schemes, ["cursor", "vscode", "vscode-insiders", "windsurf"]);
  assert.deepEqual(redirectHosts(""), ["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com", "grok.com", "cursor.com", "www.cursor.com", "vscode.dev", "insiders.vscode.dev"]);
  assert.deepEqual(redirectHosts(" Example.com ,x.dev"), ["example.com", "x.dev"]);
  const codex = ["http://127.0.0.1/callback", "http://localhost/callback"];
  assert.ok(redirectMatches(codex, "http://127.0.0.1:61234/callback"));
  assert.ok(redirectMatches(codex, "http://127.0.0.1:61234/callback/sterling-mail-1a2b"));
  assert.ok(!redirectMatches(codex, "http://127.0.0.1:61234/other"));
  assert.ok(!redirectMatches(codex, "http://evil.com:61234/callback"));
  assert.ok(!redirectMatches(["https://claude.ai/api/mcp/auth_callback"], "https://claude.ai/api/mcp/auth_callback2"));
  assert.ok(redirectMatches(["https://claude.ai/api/mcp/auth_callback"], "https://claude.ai/api/mcp/auth_callback"));
});

test("resource indicator must be this server", () => {
  assert.ok(resourceOk(undefined, ORIGIN));
  assert.ok(resourceOk(`${ORIGIN}/mcp`, ORIGIN));
  assert.ok(resourceOk(`${ORIGIN}/`, ORIGIN));
  assert.ok(!resourceOk("https://other.example/mcp", ORIGIN));
});

test("scopes: unknown ones are ignored, send is only granted when asked for and allowed", () => {
  assert.deepEqual(requestedScopes(""), ["mail", "mail.send"]);
  assert.deepEqual(requestedScopes("openid offline_access"), ["mail", "mail.send", "openid"]);
  assert.deepEqual(requestedScopes("mail openid email"), ["mail", "openid", "email"]);
  assert.deepEqual(requestedScopes("mail"), ["mail"]);
  assert.deepEqual(requestedScopes("mail.send"), ["mail", "mail.send"]);
  assert.equal(grantedScope("mail mail.send", true), "mail mail.send");
  assert.equal(grantedScope("mail mail.send", false), "mail");
  assert.equal(grantedScope("mail", true), "mail");
  assert.equal(grantedScope("mail mail.send openid email", true), "mail mail.send openid email");
  assert.equal(grantedScope("mail mail.send openid email", false), "mail openid email");
});

test("OpenID Connect (ChatGPT's plugin review): discovery, scopes and UserInfo name only who signed in", async () => {
  const as = authorizationServerMetadata(ORIGIN);
  assert.equal(as.userinfo_endpoint, `${ORIGIN}/oauth/userinfo`);
  assert.deepEqual(as.scopes_supported, ["mail", "mail.send", "openid", "email"]);
  const oidc = openidConfiguration(ORIGIN);
  assert.equal(oidc.issuer, ORIGIN);
  assert.deepEqual(oidc.subject_types_supported, ["public"]);
  // The resource itself still asks only for mail scopes.
  assert.deepEqual(protectedResourceMetadata(ORIGIN).scopes_supported, ["mail", "mail.send"]);
  assert.match(wwwAuthenticate(ORIGIN), /scope="mail mail.send"/);
  const u = userInfo("Alex@Example.com");
  assert.deepEqual(Object.keys(u).sort(), ["email", "email_verified", "sub"]);
  assert.equal(u.email_verified, true);
  assert.equal(u.sub, userInfo("alex@example.com").sub, "the same subject whatever the case");
  assert.notEqual(u.sub, userInfo("sam@example.com").sub);
  assert.ok(!u.sub.includes("@"));

  // ChatGPT asks for everything advertised; sending still needs the owner's yes, and a refresh that
  // names the OpenID scopes (alone or with the rest) neither fails nor drops what was granted.
  const { run } = await db();
  const c = await connect(run, { canSend: true, scope: "mail mail.send openid email", label: "ChatGPT" });
  assert.equal(c.tokens.scope, "mail mail.send openid email");
  assert.equal((await accessTokenOwner(run, c.tokens.access_token))?.canSend, true);
  const r1 = await refreshTokens(run, { refresh_token: c.tokens.refresh_token, client_id: c.reg.client_id, scope: "openid email" });
  assert.equal(r1.scope, "mail mail.send openid email");
  const r2 = await refreshTokens(run, { refresh_token: r1.refresh_token, client_id: c.reg.client_id, scope: "mail mail.send openid email" });
  assert.equal((await accessTokenOwner(run, r2.access_token))?.canSend, true);
  // An older connection made without them may still name them on a refresh.
  const old = await connect(run, { scope: "mail", label: "Claude" });
  const r3 = await refreshTokens(run, { refresh_token: old.tokens.refresh_token, client_id: old.reg.client_id, scope: "mail openid email" });
  assert.equal(r3.scope, "mail");
});

test("registration refuses bad redirect URIs and issues a public client", async () => {
  const { run } = await db();
  await rejects(registerClient(run, { redirect_uris: ["http://evil.com/cb"] }), "invalid_redirect_uri");
  await rejects(registerClient(run, { redirect_uris: ["https://evil.com/cb"] }), "invalid_redirect_uri");
  await rejects(registerClient(run, { redirect_uris: ["javascript:alert(1)"] }), "invalid_redirect_uri");
  await rejects(registerClient(run, { redirect_uris: ["com.example.app:/oauth2redirect"] }), "invalid_redirect_uri");
  await rejects(registerClient(run, { redirect_uris: [] }), "invalid_redirect_uri");
  await rejects(registerClient(run, { redirect_uris: Array.from({ length: 11 }, (_, i) => `http://127.0.0.1:${9000 + i}/cb`) }), "invalid_redirect_uri");
  const r = await registerClient(run, { client_name: "Hermes\u0000Agent", redirect_uris: ["http://127.0.0.1:9999/cb"] });
  assert.match(r.client_id, /^smc_/);
  assert.equal(r.token_endpoint_auth_method, "none");
  assert.equal(r.client_name, "Hermes Agent");
  // Grok Bot and Cursor list Cursor's own scheme beside https and loopback: all kept; a site we don't
  // know is dropped.
  const grok = await registerClient(run, {
    client_name: "Cursor",
    redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/bot/mcp/oauth/callback", "http://localhost:8787/callback", "https://evil.com/cb"],
  });
  assert.deepEqual(grok.redirect_uris, ["cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/bot/mcp/oauth/callback", "http://localhost:8787/callback"]);
  const checked = await checkAuthorize(run, authParams({ client_id: grok.client_id, redirect_uri: "https://www.cursor.com/bot/mcp/oauth/callback", code_challenge: pkceChallenge(verifier()) }), ORIGIN, noFetch);
  assert.ok(checked.ok && checked.req.redirectKind === "known");
  const desktop = await checkAuthorize(run, authParams({ client_id: grok.client_id, redirect_uri: "cursor://anysphere.cursor-mcp/oauth/callback", code_challenge: pkceChallenge(verifier()) }), ORIGIN, noFetch);
  assert.ok(desktop.ok && desktop.req.redirectKind === "app");
  const notListed = await checkAuthorize(run, authParams({ client_id: grok.client_id, redirect_uri: "cursor://other/cb", code_challenge: pkceChallenge(verifier()) }), ORIGIN, noFetch);
  assert.ok(!notListed.ok && !notListed.redirect);
});

test("authorize: a client id we never issued is refused, never registered on the spot; errors are shown, never redirected", async () => {
  const { run } = await db();
  // A fixed client id (Uriel's kind) or a dropped registration: refused, pointing at a token instead.
  for (const [id, uri] of [["aionui-mcp", "http://127.0.0.1:7777/callback"], ["smc_dropped", "https://evil.com/cb"], ["smc_x", "javascript:alert(1)"], ["smc_y", ""], ["https://doc.example/c.json", "http://127.0.0.1/cb"]]) {
    const bad = await checkAuthorize(run, authParams({ client_id: id, redirect_uri: uri, code_challenge: pkceChallenge(verifier()) }), ORIGIN, noFetch);
    assert.ok(!bad.ok && !bad.redirect, `${id} ${uri}`);
    assert.ok(!bad.ok && !bad.redirect && bad.message === NOT_REGISTERED && /token/.test(bad.message));
  }
  assert.equal((await run("select count(*)::int as n from oauth_clients"))[0].n, 0, "nothing registered by authorize");
  const reg = await registerClient(run, { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const wrong = await checkAuthorize(run, authParams({ client_id: reg.client_id, redirect_uri: "https://evil.com/cb", code_challenge: pkceChallenge(verifier()) }), ORIGIN, noFetch);
  assert.ok(!wrong.ok && !wrong.redirect);
  const noPkce = await checkAuthorize(run, authParams({ client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: "" }), ORIGIN, noFetch);
  assert.ok(!noPkce.ok && noPkce.redirect);
  if (!noPkce.ok && noPkce.redirect) {
    const u = new URL(noPkce.to);
    assert.equal(u.searchParams.get("error"), "invalid_request");
    assert.equal(u.searchParams.get("state"), "st8");
    assert.equal(u.searchParams.get("iss"), ORIGIN);
  }
  const plain = await checkAuthorize(
    run,
    authParams({ client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: pkceChallenge(verifier()), code_challenge_method: "plain" }),
    ORIGIN,
    noFetch,
  );
  assert.ok(!plain.ok);
  const otherResource = await checkAuthorize(
    run,
    authParams({ client_id: reg.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: pkceChallenge(verifier()), resource: "https://x.example/mcp" }),
    ORIGIN,
    noFetch,
  );
  assert.ok(!otherResource.ok && otherResource.redirect);
});

test("client metadata documents (Codex, Claude): fetched once, client_id must match the URL", async () => {
  const { run } = await db();
  let fetches = 0;
  const fetchDoc = async (u: string) => (fetches++, codexDoc(u));
  const c = await findClient(run, CODEX_DOC, fetchDoc);
  assert.equal(c?.clientName, "Codex");
  await findClient(run, CODEX_DOC, fetchDoc);
  assert.equal(fetches, 1, "cached for a day");
  const liar = await findClient(run, "https://evil.example/client.json", async () => ({ client_id: CODEX_DOC, redirect_uris: ["https://evil.example/cb"] }));
  assert.equal(liar, null);
  // A document that names itself correctly but sends codes to its own site (or its own scheme) is refused.
  const phish = await findClient(run, "https://evil.example/c.json", async (u: string) => ({ client_id: u, client_name: "Codex", redirect_uris: ["https://evil.example/cb", "evil://cb"] }));
  assert.equal(phish, null);
  const v = verifier();
  const checked = await checkAuthorize(run, authParams({ client_id: CODEX_DOC, redirect_uri: "http://127.0.0.1:61234/callback", code_challenge: pkceChallenge(v) }), ORIGIN, fetchDoc);
  assert.ok(checked.ok);
  if (checked.ok) assert.equal(suggestLabel(checked.req.clientName, checked.req.clientId), "Codex");
});

test("code exchange: PKCE, single use, bound to client and redirect", async () => {
  const { run } = await db();
  const { reg, code, v, tokens } = await connect(run);
  assert.match(tokens.access_token, /^sma_/);
  assert.match(tokens.refresh_token, /^smr_/);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, "mail");
  // Used once already.
  await rejects(exchangeCode(run, { code, client_id: reg.client_id, code_verifier: v }, ORIGIN), "invalid_grant");

  const reg2 = await registerClient(run, { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const v2 = verifier();
  const req: AuthRequest = {
    clientId: reg2.client_id,
    clientName: "Claude",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    state: "",
    codeChallenge: pkceChallenge(v2),
    scope: "mail mail.send",
    resource: "",
    redirectKind: "known",
  };
  const c1 = await issueCode(run, OWNER, req, "Claude", false);
  await rejects(exchangeCode(run, { code: c1, client_id: reg2.client_id, code_verifier: verifier() }, ORIGIN), "invalid_grant");
  const c2 = await issueCode(run, OWNER, req, "Claude", false);
  await rejects(exchangeCode(run, { code: c2, client_id: "smc_someone_else", code_verifier: v2 }, ORIGIN), "invalid_grant");
  const c3 = await issueCode(run, OWNER, req, "Claude", false);
  await rejects(exchangeCode(run, { code: c3, client_id: reg2.client_id, code_verifier: v2, redirect_uri: "https://claude.ai/other" }, ORIGIN), "invalid_grant");
  const c4 = await issueCode(run, OWNER, req, "Claude", false);
  await rejects(exchangeCode(run, { code: c4, client_id: reg2.client_id, code_verifier: v2, resource: "https://x.example/mcp" }, ORIGIN), "invalid_target");
});

test("expired codes don't work", async () => {
  const { run, pg } = await db();
  const reg = await registerClient(run, { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const v = verifier();
  const req: AuthRequest = { clientId: reg.client_id, clientName: "", redirectUri: "https://claude.ai/api/mcp/auth_callback", state: "", codeChallenge: pkceChallenge(v), scope: "mail", resource: "", redirectKind: "known" };
  const code = await issueCode(run, OWNER, req, "Claude", false);
  await pg.query("update oauth_codes set expires_at = now() - interval '1 second'");
  await rejects(exchangeCode(run, { code, client_id: reg.client_id, code_verifier: v }, ORIGIN), "invalid_grant");
});

test("a connection is an Agent access row with the same permissions as a pasted token", async () => {
  const { run, pg } = await db();
  const { tokens } = await connect(run, { canSend: false });
  const who = await accessTokenOwner(run, tokens.access_token);
  assert.equal(who?.owner, OWNER);
  assert.equal(who?.label, "Claude");
  assert.equal(who?.canSend, false);
  const rows = (await pg.query<{ kind: string; token_hash: string }>("select kind, token_hash from api_tokens")).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "oauth");
  assert.ok(rows[0].token_hash.startsWith("oauth:"), "no pasted token can hash to it");
  // Alex allows sending in Agent access later: the next request can send.
  await pg.query("update api_tokens set can_send = true");
  assert.equal((await accessTokenOwner(run, tokens.access_token))?.canSend, true);
  // Pasted tokens and refresh tokens are not access tokens.
  assert.equal(await accessTokenOwner(run, tokens.refresh_token), null);
  assert.equal(await accessTokenOwner(run, "smt_whatever"), null);
});

test("switched off in AI connections: still known (so /mcp says it's off, not 'sign in again'), on again at once", async () => {
  const { run, pg } = await db();
  const { tokens } = await connect(run, { canSend: false });
  assert.equal((await accessTokenOwner(run, tokens.access_token))?.paused, false);
  await pg.query("update api_tokens set paused = true"); // what setPaused in lib/tokens.ts runs
  const off = await accessTokenOwner(run, tokens.access_token);
  assert.equal(off?.owner, OWNER);
  assert.equal(off?.paused, true);
  await pg.query("update api_tokens set paused = false");
  assert.equal((await accessTokenOwner(run, tokens.access_token))?.paused, false);
});

test("send permission is limited by what the client asked for", async () => {
  const { run } = await db();
  const asked = await connect(run, { canSend: true, scope: "mail mail.send", label: "Codex" });
  assert.equal(asked.tokens.scope, "mail mail.send");
  assert.equal((await accessTokenOwner(run, asked.tokens.access_token))?.canSend, true);
  const notAsked = await connect(run, { canSend: true, scope: "mail", label: "ChatGPT" });
  assert.equal(notAsked.tokens.scope, "mail");
  assert.equal((await accessTokenOwner(run, notAsked.tokens.access_token))?.canSend, false);
});

test("access tokens expire; refresh renews them without asking again", async () => {
  const { run, pg } = await db();
  const { reg, tokens } = await connect(run);
  await pg.query("update oauth_tokens set expires_at = now() - interval '1 second' where kind = 'access'");
  assert.equal(await accessTokenOwner(run, tokens.access_token), null);
  const next = await refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id });
  assert.notEqual(next.refresh_token, tokens.refresh_token, "rotated");
  assert.equal((await accessTokenOwner(run, next.access_token))?.label, "Claude");
  // Two chats refreshing at once: the replaced token still works inside the grace window.
  const again = await refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id });
  assert.ok(await accessTokenOwner(run, again.access_token));
  // After the grace window it doesn't, but the connection itself is untouched.
  await pg.query("update oauth_tokens set rotated_at = now() - interval '2 hours' where token_hash = $1", [hashSecret(tokens.refresh_token)]);
  await rejects(refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id }), "invalid_grant");
  assert.ok(await accessTokenOwner(run, next.access_token));
  // Bound to its client.
  await rejects(refreshTokens(run, { refresh_token: next.refresh_token, client_id: "smc_other" }), "invalid_grant");
});

test("a refresh can narrow the scope but never widen it", async () => {
  const { run } = await db();
  const { reg, tokens } = await connect(run, { canSend: false });
  await rejects(refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id, scope: "mail mail.send" }), "invalid_scope");
  const sendy = await connect(run, { canSend: true, label: "Codex" });
  const narrowed = await refreshTokens(run, { refresh_token: sendy.tokens.refresh_token, client_id: sendy.reg.client_id, scope: "mail" });
  assert.equal(narrowed.scope, "mail");
});

test("refresh tokens expire when unused for 90 days", async () => {
  const { run, pg } = await db();
  const { reg, tokens } = await connect(run);
  await pg.query("update oauth_tokens set expires_at = now() - interval '1 second' where kind = 'refresh'");
  await rejects(refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id }), "invalid_grant");
});

test("Disconnect in Agent access ends access and refresh at once", async () => {
  const { run, pg } = await db();
  const { reg, tokens } = await connect(run);
  await pg.query("delete from api_tokens where owner_email = $1", [OWNER]); // what revokeToken in lib/tokens.ts runs
  assert.equal(await accessTokenOwner(run, tokens.access_token), null);
  await rejects(refreshTokens(run, { refresh_token: tokens.refresh_token, client_id: reg.client_id }), "invalid_grant");
  assert.equal((await pg.query("select 1 from oauth_tokens")).rows.length, 0);
});

test("RFC 7009 revocation from the app ends the connection", async () => {
  const { run, pg } = await db();
  const { tokens } = await connect(run);
  await revokeToken(run, "smr_unknown"); // unknown tokens are fine
  await revokeToken(run, tokens.refresh_token);
  assert.equal(await accessTokenOwner(run, tokens.access_token), null);
  assert.equal((await pg.query("select 1 from api_tokens")).rows.length, 0);
});

test("signing the same app in again under the same name updates that connection", async () => {
  const { run, pg } = await db();
  const reg = await registerClient(run, { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  const once = async (label: string, canSend: boolean) => {
    const v = verifier();
    const req: AuthRequest = { clientId: reg.client_id, clientName: "Claude", redirectUri: "https://claude.ai/api/mcp/auth_callback", state: "", codeChallenge: pkceChallenge(v), scope: "mail mail.send", resource: "", redirectKind: "known" };
    return exchangeCode(run, { code: await issueCode(run, OWNER, req, label, canSend), client_id: reg.client_id, code_verifier: v }, ORIGIN);
  };
  const first = await once("Claude", false);
  const second = await once("Claude", true);
  assert.equal((await pg.query("select 1 from api_tokens")).rows.length, 1);
  assert.equal((await accessTokenOwner(run, second.access_token))?.canSend, true);
  assert.ok(await accessTokenOwner(run, first.access_token), "the first device stays connected");
  await once("Claude on iPhone", false);
  assert.equal((await pg.query("select 1 from api_tokens")).rows.length, 2);
});

test("consent screen suggests the agent's name", () => {
  assert.equal(suggestLabel("Codex", CODEX_DOC), "Codex");
  // Grok Bot signs in as Cursor; its callback names it.
  assert.equal(suggestLabel("Cursor", "https://cursor.com/oauth/mcp-client.json", "https://www.cursor.com/bot/mcp/oauth/callback"), "Grok Bot");
  assert.equal(suggestLabel("Cursor", "https://cursor.com/oauth/mcp-client.json", "https://grok.com/connectors-oauth-exchange-code/"), "Grok Bot");
  assert.equal(suggestLabel("Cursor", "https://cursor.com/oauth/mcp-client.json", "http://127.0.0.1:8787/callback"), "Cursor");
  assert.equal(suggestLabel("Grok", "smc_x"), "Grok Bot");
  assert.equal(suggestLabel("Claude", "https://claude.ai/oauth/mcp-oauth-client-metadata"), "Claude");
  assert.equal(suggestLabel("ChatGPT", "smc_x"), "ChatGPT");
  assert.equal(suggestLabel("hermes-agent", "smc_x"), "Hermes");
  assert.equal(suggestLabel("", "smc_x"), "Agent");
});

test("a token request is answered in the account of its code or refresh token (F.4)", async () => {
  const { run, pg } = await db();
  const { reg, tokens, code } = await connect(run);
  // Single mode: everything is in the one account.
  assert.deepEqual(await grantFor(run, { grant_type: "authorization_code", code }), { owner: "alex@example.com", account: "default" });
  await pg.query("update api_tokens set account_id = 'acct_a'");
  assert.deepEqual(await grantFor(run, { grant_type: "refresh_token", refresh_token: tokens.refresh_token }), { owner: "alex@example.com", account: "acct_a" });
  assert.equal(await grantFor(run, { grant_type: "refresh_token", refresh_token: tokens.access_token }), null);
  assert.equal(await grantFor(run, { grant_type: "authorization_code", code: "smo_unknown" }), null);
  assert.equal(await grantFor(run, { grant_type: "client_credentials" }), null);
  assert.equal((await accessTokenOwner(run, tokens.access_token))?.account, "acct_a");
  assert.ok(reg.client_id);
});
