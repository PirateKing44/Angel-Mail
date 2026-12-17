import { cookies } from "next/headers";
import { OWNER_COOKIE } from "@/lib/auth.ts";
import { recordClick } from "@/lib/store.ts";
import { log } from "@/lib/log.ts";
import { limited } from "@/lib/limiter.ts";

// Click tracking. Public by design: recipients' browsers follow these links. The destination is
// looked up from the links stored for this send, so nothing else can be redirected to.
async function handle(req: Request, ctx: { params: Promise<{ id: string; i: string }> }, count: boolean) {
  const slow = await limited("click", req);
  if (slow) return slow;
  const { id, i } = await ctx.params;
  const index = Number.parseInt(i, 10);
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(id) || !Number.isInteger(index) || index < 0) return new Response("Link not found", { status: 404 });
  const owner = (await cookies()).get(OWNER_COOKIE)?.value === "1";
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "";
  const url = await recordClick(id, index, req.headers.get("user-agent") || "", ip, count && !owner).catch((e) => {
    log.error("click", e);
    return null;
  });
  if (!url) return new Response("Link not found", { status: 404 });
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export function GET(req: Request, ctx: { params: Promise<{ id: string; i: string }> }) {
  return handle(req, ctx, true);
}

// Link checkers often send HEAD first; forward them without counting a click.
export function HEAD(req: Request, ctx: { params: Promise<{ id: string; i: string }> }) {
  return handle(req, ctx, false);
}
