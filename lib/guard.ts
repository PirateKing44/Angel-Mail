import "server-only";
import { isDemo, requireEmail } from "./auth.ts";

// Routes that touch only our own tables (snippets, read status) still require a session.
export async function requireSignedIn(): Promise<void> {
  if (isDemo()) return;
  await requireEmail();
}
