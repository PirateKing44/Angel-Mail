import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { runOne, triageSettings } from "@/lib/autorun.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Run now for one inbox ({ account }), whatever the schedule says. Same pass as the cron.
// { sweep: true }: Sweep now (⇧T in the app), which looks a little further back and runs where the
// server can start it (lib/autotriage.ts sweepSince, sweepModel).
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const me = isDemo() ? DEMO_OWNER : await requireEmail();
    const { account, sweep } = (await req.json().catch(() => ({}))) as { account?: string; sweep?: boolean };
    if (!(await triageSettings(me)).some((s) => s.account === account)) return Response.json({ error: "Not one of your inboxes" }, { status: 404 });
    return Response.json({ result: await runOne(me, String(account), { sweep: sweep === true }) });
  } catch (e) {
    return apiError(e);
  }
}
