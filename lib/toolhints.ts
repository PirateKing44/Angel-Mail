// What every MCP tool says about itself (roadmap PL.1): a display title and the MCP safety hints the
// Claude, ChatGPT and Cursor (Grok Bot) directories review. Pure, tested in test/toolhints.test.ts,
// which fails when a tool in lib/agent.ts TOOLS has no entry here or an entry names no tool.
//
//   readOnlyHint     true only when it reads and changes nothing.
//   destructiveHint  true when what it does can't be taken back: only sending an email. Archiving,
//                    trash (a proposal the owner approves, and Gmail keeps it 30 days), reminders and
//                    drafts can all be undone in the app.
//   openWorldHint    true when it reaches people or sites outside the owner's own mailbox: only sending.
//                    Everything else stays in their mailbox and their review queues.
//   idempotentHint   true when calling it twice with the same input does nothing more than once.
//
// A new tool needs a line here; keep the reasons above true when you add one.

export type ToolHints = { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean; idempotentHint: boolean };

const read = (title: string): ToolHints => ({ title, readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true });
const write = (title: string, idempotent = false): ToolHints => ({ title, readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: idempotent });

export const TOOL_HINTS: Record<string, ToolHints> = {
  list_accounts: read("List linked inboxes"),
  search_mail: read("Search mail"),
  get_thread: read("Read a conversation"),
  triage: write("Archive, star or mark conversations"),
  get_read_status: read("Check read status"),
  list_snippets: read("List snippets"),
  create_snippet: write("Save a snippet"),
  create_draft: write("Write a draft for review"),
  request_send: write("Ask the owner to send an email"),
  // The one tool that sends: an email the owner approved in this conversation, to its recipients.
  send_approved_email: { title: "Send an approved email", readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
  propose_actions: write("Propose inbox actions"),
  // With only_due these two claim the scheduled run (bookkeeping, no mail changed), so a second call
  // returns nothing: read-only, not idempotent.
  triage_candidates: { ...read("List conversations to triage"), idempotentHint: false },
  profile_material: { ...read("Read material for the owner's profile"), idempotentHint: false },
  save_profile: write("Save the owner's profile", true),
  get_proposal: read("Check a proposal"),
  get_send_status: read("Check a send"),
  list_my_drafts: read("List my drafts"),
  get_draft_review: read("Check a draft's review"),
  revise_draft: write("Revise a returned draft"),
  wait_for_review: read("Wait for the owner's review"),
  get_writing_feedback: read("Read writing feedback"),
  list_reminders: read("List reminders"),
  set_reminder: write("Set a reminder", true),
  cancel_reminder: write("Cancel a reminder", true),
  list_unsubscribe_queue: read("List unsubscribes to finish"),
  complete_unsubscribe: write("Report an unsubscribe", true),
  sort_conversations: write("Sort conversations into a proposal"),
  build_voice_profile: write("Build the voice profile"),
  draft_reply: write("Draft a reply in the owner's voice"),
};

// The annotations object tools/list sends (MCP 2025-06-18 ToolAnnotations).
export function annotationsFor(name: string): ToolHints | undefined {
  return TOOL_HINTS[name];
}
