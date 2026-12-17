import { DEMO_OWNER } from "@/lib/persona.ts";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";

// The steps of /welcome after a sign-up (lib/edition.ts onboarding), as data components/Welcome.tsx
// draws. 404 when the edition has none (a self-hosted copy).
export const maxDuration = 60;

export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    const steps = await edition().onboarding(owner);
    return steps ? Response.json(steps) : Response.json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return apiError(e);
  }
}
