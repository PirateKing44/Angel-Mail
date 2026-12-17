import "server-only";
import { HttpError } from "./auth.ts";
import { workerFor } from "./tokens.ts";
import { APP_NAME } from "./brand.ts";
import { withAccount } from "./scope.ts";

// The worker routes (app/api/jobs/next, heartbeat, :id/result) take only a worker's own token (smw_).
// A session, an agent's MCP token or a signed-in app is refused there, and a worker token is refused
// everywhere else (lib/tokens.ts tokenOwner).
export async function requireWorker(req: Request) {
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const w = bearer ? await workerFor(bearer) : null;
  if (!w) throw new HttpError(401, `This worker's token was refused. Make a new one in ${APP_NAME} → Settings → AI connections, then run angel worker login.`);
  return w;
}

// The worker's request, in its owner's account (lib/scope.ts).
export async function asWorker<T>(req: Request, fn: (w: NonNullable<Awaited<ReturnType<typeof workerFor>>>) => Promise<T>): Promise<T> {
  const w = await requireWorker(req);
  return withAccount(w.account, () => fn(w));
}
