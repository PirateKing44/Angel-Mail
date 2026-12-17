import type { ReadStatus, ReminderInfo, Thread } from "./types.ts";

export type ThreadData = { thread: Thread; status: Record<string, ReadStatus>; reminder: ReminderInfo | null };

// GET /api/threads/[id] wraps the conversation with its tracking and reminder data.
// Reject an incomplete response while the caller can still show a local load error.
export function parseThreadData(value: unknown): ThreadData {
  const data = value as Partial<ThreadData> | null;
  if (!data?.thread || !Array.isArray(data.thread.messages)) throw new Error("Couldn't load this conversation.");
  return { thread: data.thread, status: data.status ?? {}, reminder: data.reminder ?? null };
}
