import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { createWorkerToken } from "@/lib/tokens.ts";
import { listWorkers } from "@/lib/workers.ts";
import { DEMO_OWNER } from "@/lib/persona.ts";

// Settings → AI connections: the owner's workers (lib/jobs.ts), and a new one's token, shown once.
const owner = async () => (isDemo() ? DEMO_OWNER : requireEmail());

export async function GET() {
  try {
    return Response.json({ workers: await listWorkers(await owner()) });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const { label } = (await req.json().catch(() => ({}))) as { label?: string };
    return Response.json(await createWorkerToken(await owner(), String(label || "Worker")));
  } catch (e) {
    return apiError(e);
  }
}
