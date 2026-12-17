import { apiError, requireEmail } from "@/lib/auth.ts";
import { listAccounts } from "@/lib/accounts.ts";
import { readStatusByMessage } from "@/lib/store.ts";

// Polled by an open thread so a new open shows up without reloading.
export async function GET(req: Request) {
  try {
    const inboxes = (await listAccounts(await requireEmail())).map((a) => a.email);
    const threadId = new URL(req.url).searchParams.get("thread") || "";
    return Response.json({ status: await readStatusByMessage(threadId ? [threadId] : [], inboxes) });
  } catch (e) {
    return apiError(e);
  }
}
