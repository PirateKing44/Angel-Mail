import { cookies } from "next/headers";
import { OWNER_COOKIE } from "@/lib/auth.ts";
import { PIXEL_GIF } from "@/lib/tracking.ts";
import { recordOpen } from "@/lib/store.ts";
import { log } from "@/lib/log.ts";
import { limited } from "@/lib/limiter.ts";

// The open-tracking pixel. Public by design: recipients' mail clients fetch it.
export async function GET(req: Request, ctx: { params: Promise<{ file: string }> }) {
  const slow = await limited("pixel", req);
  if (slow) return slow;
  const { file } = await ctx.params;
  const id = file.replace(/\.gif$/, "");
  const owner = (await cookies()).get(OWNER_COOKIE)?.value === "1";
  if (/^[A-Za-z0-9_-]{8,40}$/.test(id) && !owner) {
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "";
    await recordOpen(id, req.headers.get("user-agent") || "", ip).catch((e) => log.error("pixel", e));
  }
  return new Response(PIXEL_GIF, {
    headers: {
      "content-type": "image/gif",
      "cache-control": "no-store, no-cache, must-revalidate, private, max-age=0",
      pragma: "no-cache",
      expires: "0",
    },
  });
}
