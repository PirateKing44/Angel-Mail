import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { createToken, listTokens } from "@/lib/tokens.ts";
import { ownerName } from "@/lib/owner.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

export async function GET() {
  try {
    const me = await owner();
    // ownerName: how the agent instruction on the page names the owner (lib/agentdocs.ts agentRule).
    return Response.json({ tokens: await listTokens(me), ownerName: await ownerName(me) });
  } catch (e) {
    return apiError(e);
  }
}

// Creates a token for an agent. The token is returned once and never shown again.
export async function POST(req: Request) {
  try {
    const { label, canSend } = (await req.json().catch(() => ({}))) as { label?: string; canSend?: boolean };
    return Response.json(await createToken(await owner(), String(label || "Agent"), canSend === true));
  } catch (e) {
    return apiError(e);
  }
}
