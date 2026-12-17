import { apiError, requireEmail, signPurpose } from "@/lib/auth.ts";
import { rateLimitIp } from "@/lib/limiter.ts";
import { newId } from "@/lib/store.ts";

// The Mac app asks for this before opening "Add account" in the system browser.
export async function POST(req: Request) {
  try {
    await rateLimitIp("auth", req);
    // Single use: the callback spends its nonce (SEC.2).
    return Response.json({ ticket: await signPurpose("link", await requireEmail(), "5m", newId(16)) });
  } catch (e) {
    return apiError(e);
  }
}
