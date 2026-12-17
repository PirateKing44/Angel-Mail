import { apiError } from "@/lib/auth.ts";
import { requireSignedIn } from "@/lib/guard.ts";
import { importSnippets } from "@/lib/store.ts";

// Body: { snippets: [{ name, subject?, bodyHtml }] }, sent by the Snippets page's "Import JSON".
export async function POST(req: Request) {
  try {
    await requireSignedIn();
    const b = (await req.json()) as { snippets?: { name: string; subject?: string; bodyHtml: string; source?: string }[] };
    if (!Array.isArray(b.snippets)) return Response.json({ error: "Expected { snippets: [...] }" }, { status: 400 });
    return Response.json(await importSnippets(b.snippets.slice(0, 1000)));
  } catch (e) {
    return apiError(e);
  }
}
