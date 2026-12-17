import { apiError } from "@/lib/auth.ts";
import { requireSignedIn } from "@/lib/guard.ts";
import { deleteSnippet, saveSnippet } from "@/lib/store.ts";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireSignedIn();
    const { id } = await ctx.params;
    const b = (await req.json()) as { name?: string; subject?: string; bodyHtml?: string };
    return Response.json({ snippet: await saveSnippet({ id, name: String(b.name || ""), subject: b.subject, bodyHtml: String(b.bodyHtml || "") }) });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireSignedIn();
    await deleteSnippet((await ctx.params).id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
