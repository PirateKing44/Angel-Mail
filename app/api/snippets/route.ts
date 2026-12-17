import { apiError } from "@/lib/auth.ts";
import { requireSignedIn } from "@/lib/guard.ts";
import { listSnippets, saveSnippet } from "@/lib/store.ts";

export async function GET() {
  try {
    await requireSignedIn();
    return Response.json({ snippets: await listSnippets() });
  } catch (e) {
    return apiError(e);
  }
}

export async function POST(req: Request) {
  try {
    await requireSignedIn();
    const b = (await req.json()) as { name?: string; subject?: string; bodyHtml?: string };
    if (!b.name?.trim()) return Response.json({ error: "Name the snippet" }, { status: 400 });
    return Response.json({ snippet: await saveSnippet({ name: b.name, subject: b.subject, bodyHtml: String(b.bodyHtml || "") }) });
  } catch (e) {
    return apiError(e);
  }
}
