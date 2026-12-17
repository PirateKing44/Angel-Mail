import { DEMO_OWNER } from "@/lib/persona.ts";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";

// The edition's extra Settings sections (lib/edition.ts settings), as data components/SettingsModal.tsx
// draws: none on a self-hosted copy.
export async function GET() {
  try {
    const owner = isDemo() ? DEMO_OWNER : await requireEmail();
    return Response.json({ sections: await edition().settings(owner) });
  } catch (e) {
    return apiError(e);
  }
}
