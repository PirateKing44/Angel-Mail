import { TOOLS, type ToolContext } from "@/lib/agent.ts";
import { log } from "@/lib/log.ts";
import { tokenOwner } from "@/lib/tokens.ts";
import { UNEXPECTED, ownWordsOnly } from "@/lib/errors.ts";
import { isDemo } from "@/lib/auth.ts";
import { serverInstructions } from "@/lib/agentdocs.ts";
import { config } from "@/lib/config.ts";
import { PromptError, getPrompt, promptList } from "@/lib/agentprompts.ts";
import { APP_NAME, fill, fillAll, slug } from "@/lib/brand.ts";
import { namesFor } from "@/lib/owner.ts";
import { wwwAuthenticate } from "@/lib/oauth.ts";
import { CORS, originOf, preflight } from "@/lib/oauthhttp.ts";
import { limited } from "@/lib/limiter.ts";
import { withAccount } from "@/lib/scope.ts";
import { accountOf } from "@/lib/tenants.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";
import { toolEvent } from "@/lib/audit.ts";
import { agentActor, audit } from "@/lib/auditlog.ts";
import { PUBLIC_DEMO_OFF } from "@/lib/publicdemo.ts";
import { publicDemoNow } from "@/lib/publicdemoserver.ts";

// Model Context Protocol over Streamable HTTP, stateless: each POST carries one JSON-RPC message and
// gets a JSON reply. MCP clients connect either by signing in once (OAuth, lib/oauth.ts: a 401 here
// points them at /.well-known/oauth-protected-resource/mcp, and they keep a refresh token), or with
//   Authorization: Bearer smt_…   (a token from Agent access, for scripts and the CLI)
// Text for agents names the owner (lib/owner.ts ownerName) and the product (lib/brand.ts APP_NAME):
// descriptions and errors are filled here, per request. serverInfo.title is the product's name;
// the key agents' configs use for this server is `angel-mail` for new connections and `sterling-mail` for
// older ones; the server never sees it, so both work (docs/RENAME-INTERNAL.md, N.1c).

// wait_for_review holds a request for up to 50 s.
export const maxDuration = 60;

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

const rpcResult = (id: RpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handle(msg: RpcRequest, ctx: ToolContext) {
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion || "");
      return rpcResult(msg.id, {
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: slug(APP_NAME), title: APP_NAME, version: "0.4.0" },
        // The cloud is the server the directory plugins connect to (roadmap PL.1).
        instructions: serverInstructions(ctx.names, { listed: config().edition === "cloud" }),
      });
    }
    case "ping":
      return rpcResult(msg.id, {});
    case "tools/list":
      return rpcResult(msg.id, {
        tools: TOOLS.filter((t) => !t.needsSend || ctx.canSend).map(({ name, description, inputSchema, annotations }) => ({ name, title: annotations?.title, ...fillAll({ description, inputSchema }, ctx.names), annotations })),
      });
    // Named workflows (lib/agentprompts.ts): the steps an agent follows, picked from the client's menu.
    case "prompts/list":
      return rpcResult(msg.id, { prompts: promptList(ctx.names) });
    case "prompts/get":
      try {
        return rpcResult(msg.id, getPrompt(String(msg.params?.name || ""), msg.params?.arguments, ctx.names));
      } catch (e) {
        if (e instanceof PromptError) return rpcError(msg.id, -32602, e.message);
        throw e;
      }
    case "tools/call": {
      const name = String(msg.params?.name || "");
      const tool = TOOLS.find((t) => t.name === name && (!t.needsSend || ctx.canSend));
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      const args = (msg.params?.arguments as Record<string, unknown>) || {};
      // The tools that change something are each one audit event (lib/audit.ts: the tool, ids, counts).
      const record = async (out: unknown, ok: boolean) => {
        const e = toolEvent(name, args, out, ok);
        if (e) await audit({ owner: ctx.owner, actor: agentActor(ctx.tokenId, ctx.label), ...e });
      };
      try {
        const out = await tool.run(args, ctx);
        await record(out, true);
        return rpcResult(msg.id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out });
      } catch (e) {
        await record(null, false);
        if (ownWordsOnly(e) === UNEXPECTED) log.error("mcp tool", e, { tool: name });
        // Tool failures go back to the model as results it can read, not protocol errors.
        return rpcResult(msg.id, { content: [{ type: "text", text: `Error: ${fill(ownWordsOnly(e), ctx.names)}` }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

// A JSON-RPC batch holds at most this many messages (MCP clients send one at a time).
const MAX_BATCH = 20;

export async function POST(req: Request) {
  // The public demo (lib/publicdemo.ts): demo mailbox only, tighter limits, or off with DEMO_PUBLIC_MCP=0.
  const pd = publicDemoNow();
  if (pd.on && !pd.mcp) return Response.json(rpcError(null, -32001, PUBLIC_DEMO_OFF.mcp), { status: 404, headers: CORS });
  const header = req.headers.get("authorization") || "";
  const bearer = bearerOf(header);
  // Demo (local only): a token made in the demo's Agent access counts as that agent (so the queue shows
  // its name); with no token at all, it behaves like a token that may send, so the whole flow can be
  // tested. A token that doesn't check out is refused there too, and MCP_DEMO_OPEN=0 makes the demo
  // refuse a missing one like production does, so clients start signing in (OAuth) and that can be tested.
  const token = await tokenOwner(bearer).catch(() => null);
  // A connection that checks out has a limit of its own; everyone else shares their address's, so
  // strangers can't use up the owner's agents' (C15).
  const slow = await limited("mcp", req, token && !pd.on ? `owner:${token.owner}` : undefined, CORS);
  if (slow) return slow;
  const open = isDemo() && !header && process.env.MCP_DEMO_OPEN !== "0";
  const who = token || (open ? { owner: DEMO_OWNER, tokenId: "demo", label: "demo", canSend: true, mayAct: [] } : null);
  if (!who) return notConnected(req, bearer);
  // Everything below works in the token's account (lib/scope.ts; the demo's open door: the demo owner's).
  const account = "account" in who ? who.account : await accountOf(who.owner);
  return withAccount(account, () => answer(req, who));
}

async function answer(req: Request, who: Omit<ToolContext, "names"> & { paused?: boolean }) {
  // Switched off in Settings → AI connections: a 403 (not 401), so the app doesn't start a new sign-in.
  if (who.paused) {
    const names = await namesFor(who.owner);
    return Response.json(rpcError(null, -32002, fill(`{Owner} turned ${who.label} off in {app} (Settings → AI connections). Tell them; it works again once they turn it back on.`, names)), { status: 403, headers: CORS });
  }
  let body: RpcRequest | RpcRequest[];
  try {
    body = await req.json();
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error"), { status: 400, headers: CORS });
  }
  const msgs = Array.isArray(body) ? body : [body];
  if (msgs.length > MAX_BATCH) return Response.json(rpcError(null, -32600, `At most ${MAX_BATCH} messages in one request.`), { status: 400, headers: CORS });
  const replies = [];
  const ctx = { ...who, names: await namesFor(who.owner) };
  let first = true;
  for (const m of msgs) {
    if (m.id === undefined || m.id === null) continue; // notifications get no reply
    // Each message after the first counts against the per-IP limit like a request of its own, so a
    // batch can't run more calls than separate requests could (SEC.2).
    if (!first && (await limited("mcp", req, who.tokenId === "demo" || publicDemoNow().on ? undefined : `owner:${who.owner}`))) {
      replies.push(rpcError(m.id, -32000, "Too many requests. Wait a minute, then try again."));
      continue;
    }
    first = false;
    replies.push(await handle(m, ctx));
  }
  if (!replies.length) return new Response(null, { status: 202, headers: CORS });
  return Response.json(Array.isArray(body) ? replies : replies[0], { headers: CORS });
}

const bearerOf = (header: string) => header.replace(/^Bearer\s+/i, "").trim();

// The 401 that starts an app's sign-in: WWW-Authenticate names the metadata (lib/oauth.ts).
function notConnected(req: Request, bearer: string) {
  return Response.json(rpcError(null, -32001, `Not connected. Connect this app to ${APP_NAME} (it opens a sign-in page), or use a token from Agent access.`), {
    status: 401,
    headers: { ...CORS, "www-authenticate": wwwAuthenticate(originOf(req), bearer ? "invalid_token" : undefined) },
  });
}

export const OPTIONS = preflight;

// No server-sent event stream (stateless). Some apps try GET first to find out how to connect: without
// a working token they get the same 401 as a POST, so they start signing in; with one, 405 (the spec's
// "no stream here"), and they carry on with POST.
export async function GET(req: Request) {
  const slow = await limited("mcp", req, undefined, CORS);
  if (slow) return slow;
  const header = req.headers.get("authorization") || "";
  const open = isDemo() && !header && process.env.MCP_DEMO_OPEN !== "0";
  if (!open && !(await tokenOwner(bearerOf(header)).catch(() => null))) return notConnected(req, bearerOf(header));
  return new Response(`${APP_NAME} MCP: POST JSON-RPC here. No server-sent event stream.`, { status: 405, headers: { ...CORS, allow: "POST" } });
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { ...CORS, allow: "POST" } });
}
