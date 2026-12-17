import { HttpError, apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { activeAccount, listAccounts } from "@/lib/accounts.ts";
import { listCalendarEvents } from "@/lib/gcal.ts";
import { meetingPrefill, nextFreeSlot } from "@/lib/meeting.ts";
import { validZone } from "@/lib/remind.ts";
import type { Person } from "@/lib/types.ts";

type Body = { subject?: string; timezone?: string; messages?: { from: Person; to?: Person[]; cc?: Person[]; date: number; text?: string }[] };

// Create a Meeting for the iPhone app: the same pre-fill the web panel works out in the browser
// (lib/meeting.ts), from the conversation the phone already has, plus the next free slot on the
// inbox's calendar when the emails don't propose a time. Nothing is created here.
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    const account = isDemo() ? owner : await activeAccount();
    const b = (await req.json()) as Body;
    if (b?.messages !== undefined && !Array.isArray(b.messages)) throw new HttpError(400, "messages must be a list");
    const tz = validZone(b.timezone) ? String(b.timezone) : "America/New_York";
    const messages = (b.messages || []).filter((m) => m && typeof m === "object").slice(-30).map((m) => ({ from: m.from, to: m.to || [], cc: m.cc || [], date: Number(m.date) || 0, text: String(m.text || "").slice(0, 20_000) }));
    const mine = new Set([account, owner, ...(isDemo() ? [] : (await listAccounts(owner)).map((a) => a.email))].map((e) => e.toLowerCase()));
    const prefill = meetingPrefill(String(b.subject || ""), messages, mine, tz);
    let slot: { date: string; time: string } | null = null;
    if (!prefill.when?.time) {
      const now = Date.now();
      const busy = isDemo() ? [] : await listCalendarEvents(account, now, now + 14 * 86_400_000).then((evs) => evs.filter((e) => e.busy)).catch(() => []);
      slot = nextFreeSlot(busy, now, 30, tz);
    }
    return Response.json({ ...prefill, slot, timezone: prefill.when?.timezone || tz });
  } catch (e) {
    return apiError(e);
  }
}
