import { apiError, requireEmail } from "@/lib/auth.ts";
import { mailbox } from "@/lib/mail.ts";
import { rateLimit } from "@/lib/limiter.ts";
import { cleanRule, confirmed } from "@/lib/forever.ts";
import { listRules, previewRule, removeRule, runRuleNow, saveRule, switchRule } from "@/lib/forever-server.ts";

// Run now can delete for up to 40 s.
export const maxDuration = 60;

// Retention rules (roadmap CL.2, lib/forever.ts): this inbox's rules.
export async function GET() {
  try {
    const owner = await requireEmail();
    const box = await mailbox();
    const [rules, labels] = await Promise.all([listRules(owner, (await box.me()).email), box.userLabels().catch(() => [] as string[])]);
    return Response.json({ rules, labels: labels.sort((a, b) => a.localeCompare(b)) });
  } catch (e) {
    return apiError(e);
  }
}

// { action: "preview", rule } what it would delete now; "save" { rule, enabled? }; "switch" { id, on };
// "remove" { id }; "run" { id, confirm: "delete" } runs it at once.
export async function POST(req: Request) {
  try {
    const owner = await requireEmail();
    const body = (await req.json().catch(() => ({}))) as { action?: unknown; rule?: unknown; id?: unknown; on?: unknown; enabled?: unknown; confirm?: unknown };
    const box = await mailbox();
    const inbox = (await box.me()).email;
    const id = typeof body.id === "string" ? body.id : "";
    switch (body.action) {
      case "preview":
      case "save": {
        const rule = cleanRule(body.rule);
        if (typeof rule === "string") return Response.json({ error: rule }, { status: 400 });
        if (body.action === "preview") return Response.json(await previewRule(box, rule));
        return Response.json({ ok: true, rule: await saveRule(owner, inbox, rule, body.enabled !== false) });
      }
      case "switch":
        return Response.json({ ok: true, rule: await switchRule(owner, id, body.on === true) });
      case "remove":
        await removeRule(owner, id);
        return Response.json({ ok: true });
      case "run":
        if (!confirmed(body.confirm)) return Response.json({ error: "Type delete to confirm: this can't be undone." }, { status: 400 });
        await rateLimit("forever", owner);
        return Response.json({ ok: true, ...(await runRuleNow(owner, id)) });
      default:
        return Response.json({ error: "Bad request" }, { status: 400 });
    }
  } catch (e) {
    return apiError(e);
  }
}
