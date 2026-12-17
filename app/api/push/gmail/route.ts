import { after } from "next/server";
import { config } from "@/lib/config.ts";
import { limited } from "@/lib/limiter.ts";
import { log } from "@/lib/log.ts";
import { MAX_BODY, parsePushBody } from "@/lib/gmailpush.ts";
import { checkPushRequest, drainPush, pushReceived } from "@/lib/push.ts";

// Processing a push after the answer can take a Gmail history read and a few reminder checks.
export const maxDuration = 60;

// Gmail push (lib/gmailpush.ts, roadmap M4.4): Pub/Sub delivers Gmail's "this inbox changed" here.
// Public, but only a push carrying Google's OIDC token for the configured service account and
// audience (or, when configured for it, the shared token in the URL) is believed; anything else gets
// 401. The body is read for the inbox address and the historyId only. The answer is quick (204, which
// Pub/Sub takes as delivered) and the inbox is read after it. Off (404) unless push is configured.
export async function POST(req: Request) {
  const push = config().gmailPush;
  if (!push.on) return new Response(null, { status: 404 });
  const slow = await limited("push", req);
  if (slow) return slow;

  const checked = await checkPushRequest(req, push);
  if (!checked.ok) {
    log.warn("gmail push refused", { why: checked.why });
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }

  const raw = await req.text().catch(() => "");
  const got = raw.length <= MAX_BODY ? parsePushBody(raw) : null;
  // A checked push we can't read would only come again: take it and drop it.
  if (!got) {
    log.warn("gmail push unreadable", { bytes: raw.length });
    return new Response(null, { status: 204 });
  }

  try {
    const { queued } = await pushReceived(got);
    if (queued) after(() => drainPush({ account: got.account, budgetMs: 40_000 }).catch((e) => log.error("gmail push drain", e)));
  } catch (e) {
    // Not stored: let Pub/Sub send it again.
    log.error("gmail push not queued", e);
    return Response.json({ error: "Try again" }, { status: 503 });
  }
  return new Response(null, { status: 204 });
}
