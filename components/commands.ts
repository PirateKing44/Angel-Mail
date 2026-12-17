// One registry drives the keyboard, the command palette (Cmd+K) and the shortcut sheet (! or ?).

export type CommandId =
  | "palette"
  | "shortcuts"
  | "search"
  | "undo"
  | "next"
  | "prev"
  | "open"
  | "back"
  | "done"
  | "undone"
  | "star"
  | "readToggle"
  | "trash"
  | "shred"
  | "goCleanup"
  | "spam"
  | "notSpam"
  | "unsubscribe"
  | "goUnsubscribed"
  | "compose"
  | "reply"
  | "replyAll"
  | "forward"
  | "drafts"
  | "goInbox"
  | "goImportant"
  | "goStarred"
  | "goDrafts"
  | "goSent"
  | "goDone"
  | "goReminders"
  | "goScheduled"
  | "sendLater"
  | "goFollowUp"
  | "remind"
  | "remindDraft"
  | "attach"
  | "draftForMe"
  | "reminderSettings"
  | "goSpam"
  | "goTrash"
  | "goAll"
  | "goAgentDrafts"
  | "sendBack"
  | "discardAgent"
  | "goAgentProposals"
  | "sweep"
  | "toggleSelect"
  | "approveSelected"
  | "goSnippets"
  | "goLearning"
  | "newSnippet"
  | "useSnippet"
  | "send"
  | "sendDone"
  | "hyperlink"
  | "schedule"
  | "openAttachment"
  | "allFiles"
  | "discard"
  | "refresh"
  | "settings"
  | "starGitHub"
  | "signOut";

export type Command = { id: CommandId; label: string; section: string; keys: string[]; also?: string }; // also: more words ⌘K finds it by

export const COMMANDS: Command[] = [
  { id: "palette", label: "Command palette", section: "Actions", keys: ["⌘", "K"] },
  { id: "shortcuts", label: "All shortcuts", section: "Actions", keys: ["!"] },
  { id: "search", label: "Search", section: "Actions", keys: ["/"] },
  { id: "undo", label: "Undo (also takes back an email while it's sending)", section: "Actions", keys: ["Z"], also: "undo send unsend cmd+z" },
  { id: "refresh", label: "Refresh", section: "Actions", keys: ["shift", "R"] },

  { id: "next", label: "Next conversation", section: "Navigation", keys: ["J"] },
  { id: "prev", label: "Previous conversation", section: "Navigation", keys: ["K"] },
  { id: "open", label: "Open", section: "Navigation", keys: ["enter"] },
  { id: "back", label: "Back", section: "Navigation", keys: ["esc"] },

  { id: "done", label: "Mark Done", section: "Conversations", keys: ["E"] },
  { id: "undone", label: "Mark not Done", section: "Conversations", keys: ["shift", "E"] },
  { id: "remind", label: "Remind Me", section: "Conversations", keys: ["H"] },
  { id: "star", label: "Star", section: "Conversations", keys: ["S"] },
  { id: "readToggle", label: "Mark Read or Unread", section: "Conversations", keys: ["U"] },
  { id: "trash", label: "Trash", section: "Conversations", keys: ["#"] },
  { id: "shred", label: "Shred: delete forever, skipping Trash", section: "Conversations", keys: ["⌘", "⌫"], also: "delete forever permanently erase remove sensitive private" },
  { id: "spam", label: "Mark as Spam", section: "Conversations", keys: ["⌘", "shift", "1"] },
  { id: "notSpam", label: "Mark as Not Spam: move to Inbox", section: "Conversations", keys: ["⌘", "shift", "1"], also: "unspam unmark remove out of spam junk move inbox" },
  { id: "unsubscribe", label: "Unsubscribe and mark Done", section: "Conversations", keys: ["⌘", "D"] },

  { id: "compose", label: "Compose", section: "Messages", keys: ["C"] },
  { id: "reply", label: "Reply", section: "Messages", keys: ["R"] },
  { id: "replyAll", label: "Reply All", section: "Messages", keys: ["enter"] },
  { id: "forward", label: "Forward", section: "Messages", keys: ["F"] },
  { id: "useSnippet", label: "Use Snippet", section: "Messages", keys: ["⌘", ";"] },
  { id: "schedule", label: "Create a Meeting", section: "Messages", keys: ["B"], also: "schedule with these people event invite calendar zoom google meet" },
  { id: "openAttachment", label: "Open attachment", section: "Messages", keys: ["⌘", "O"] },
  { id: "allFiles", label: "All files in this conversation", section: "Messages", keys: ["⌘", "shift", "O"], also: "attachments download all zip" },

  { id: "send", label: "Send", section: "Compose", keys: ["⌘", "enter"] },
  { id: "sendDone", label: "Send and mark done", section: "Compose", keys: ["⌘", "shift", "enter"], also: "archive reply" },
  { id: "hyperlink", label: "Link selected words", section: "Compose", keys: ["⌘", "K"] },
  { id: "discard", label: "Discard Draft", section: "Compose", keys: ["⌘", "shift", ","] },
  { id: "remindDraft", label: "Remind me if no reply", section: "Compose", keys: ["⌘", "shift", "H"] },
  { id: "sendLater", label: "Send later", section: "Compose", keys: ["⌘", "shift", "L"], also: "schedule send tomorrow morning time date" },
  { id: "attach", label: "Attach files", section: "Compose", keys: ["⌘", "shift", "U"] },
  { id: "draftForMe", label: "Draft for me in your voice", section: "Compose", keys: ["⌘", "J"], also: "ai write reply voice" },

  { id: "drafts", label: "Drafts", section: "Folders", keys: ["D"] },
  { id: "goAgentDrafts", label: "Go to Agent drafts", section: "Folders", keys: ["G", "then", "Q"] },
  { id: "goAgentProposals", label: "Go to Agent proposals", section: "Folders", keys: ["G", "then", "P"] },
  { id: "goInbox", label: "Go to Inbox", section: "Folders", keys: ["G", "then", "I"] },
  { id: "goImportant", label: "Go to Important", section: "Folders", keys: [] },
  { id: "goStarred", label: "Go to Starred", section: "Folders", keys: ["G", "then", "S"] },
  { id: "goDrafts", label: "Go to Drafts", section: "Folders", keys: ["G", "then", "D"] },
  { id: "goSent", label: "Go to Sent", section: "Folders", keys: ["G", "then", "T"] },
  { id: "goDone", label: "Go to Done", section: "Folders", keys: ["G", "then", "E"] },
  { id: "goFollowUp", label: "Go to Follow up", section: "Folders", keys: ["G", "then", "F"] },
  { id: "goReminders", label: "Go to Reminders", section: "Folders", keys: ["G", "then", "H"] },
  { id: "goScheduled", label: "Go to Scheduled", section: "Folders", keys: [], also: "send later scheduled emails" },
  { id: "goUnsubscribed", label: "Go to Unsubscribed", section: "Folders", keys: ["G", "then", "U"] },
  { id: "goSnippets", label: "Go to Snippets", section: "Folders", keys: ["G", "then", ";"] },
  { id: "goLearning", label: "How you use email", section: "Folders", keys: ["G", "then", "L"] },
  { id: "goSpam", label: "Go to Spam", section: "Folders", keys: ["G", "then", "!"] },
  { id: "goTrash", label: "Go to Trash", section: "Folders", keys: ["G", "then", "#"] },
  { id: "goAll", label: "Go to All Mail", section: "Folders", keys: ["G", "then", "A"] },

  { id: "sendBack", label: "Send back to the agent, with a note", section: "Agent drafts", keys: ["⌘", "shift", "E"] },
  { id: "discardAgent", label: "Discard (deletes the draft)", section: "Agent drafts", keys: ["⌘", "shift", ","] },
  { id: "sweep", label: "Sweep the inbox now: sort it and draft the replies it needs", section: "Agent proposals", keys: ["shift", "T"], also: "triage sort categorize clean up run now agent pass catch up" },
  { id: "toggleSelect", label: "Switch a proposed action on or off", section: "Agent proposals", keys: ["X"] },
  { id: "approveSelected", label: "Approve the batch (the actions that are on)", section: "Agent proposals", keys: ["⌘", "enter"] },

  { id: "newSnippet", label: "Create Snippet", section: "Snippets", keys: ["C"] },
  { id: "settings", label: "Settings", section: "Account", keys: ["⌘", ","], also: "preferences options signature reminders" },
  { id: "reminderSettings", label: "Reminder settings", section: "Account", keys: [] },
  { id: "goCleanup", label: "Free up space and retention rules", section: "Account", keys: [], also: "storage cleanup delete forever empty trash spam old mail big emails attachments codes retention rules" },
  { id: "starGitHub", label: "Star on GitHub", section: "Account", keys: [], also: "open source github support" },
  { id: "signOut", label: "Sign out", section: "Account", keys: [] },
];

// With a conversation highlighted or open, what you can do to it is listed first in ⌘K.
const ON_CONVERSATION: CommandId[] = ["done", "remind", "star", "replyAll", "reply", "forward", "readToggle", "unsubscribe", "schedule", "trash", "spam", "notSpam", "shred", "undone"];

// What ⌘K lists for what was typed. Only one of Mark as Spam and Mark as Not Spam applies to a
// conversation, so only that one is offered; in Spam it comes first.
export function paletteCommands(query: string, on: { conversation: boolean; spam: boolean }): Command[] {
  const q = query.toLowerCase().trim();
  const hidden: CommandId = on.spam ? "spam" : "notSpam";
  const rank = (id: CommandId) => {
    if (on.spam && id === "notSpam") return -1;
    return on.conversation && ON_CONVERSATION.includes(id) ? ON_CONVERSATION.indexOf(id) : ON_CONVERSATION.length;
  };
  return COMMANDS.filter((c) => c.id !== "palette" && c.id !== hidden && (!q || c.label.toLowerCase().includes(q) || c.section.toLowerCase().includes(q) || !!c.also?.includes(q)))
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c.id) - rank(b.c.id) || a.i - b.i)
    .map((x) => x.c);
}

// On a conversation in Spam, ⌘⇧1 takes it out, and so does Mark not Done (back in the Inbox with
// the Spam label still on would leave it in Spam).
export function onSpam(id: CommandId, spam: boolean): CommandId {
  return spam && (id === "spam" || id === "undone") ? "notSpam" : id;
}

// Keys typed outside text fields. "shift+" is added only for letters; symbols like ! and #
// already carry their shift. "mod" is Cmd on Mac, Ctrl elsewhere.
export const KEYMAP: Record<string, CommandId> = {
  "mod+k": "palette",
  "mod+j": "draftForMe",
  "!": "shortcuts",
  "?": "shortcuts",
  "/": "search",
  z: "undo",
  "shift+z": "undo",
  "mod+z": "undo", // outside a text field; Undo send listens for it too
  "shift+r": "refresh",
  j: "next",
  arrowdown: "next",
  k: "prev",
  arrowup: "prev",
  enter: "open",
  o: "open",
  escape: "back",
  e: "done",
  "shift+e": "undone",
  s: "star",
  u: "readToggle",
  "#": "trash",
  "mod+backspace": "shred",
  "mod+delete": "shred",
  "mod+shift+1": "spam",
  "mod+!": "spam",
  "mod+d": "unsubscribe", // left hand; ⌘U works too
  "mod+u": "unsubscribe",
  c: "compose",
  r: "reply",
  f: "forward",
  d: "drafts",
  b: "schedule",
  "mod+o": "openAttachment",
  "mod+shift+o": "allFiles",
  h: "remind",
  "mod+shift+e": "sendBack",
  "mod+<": "discardAgent", // ⌘⇧, (shift turns , into <)
  x: "toggleSelect",
  "shift+t": "sweep",
  "mod+enter": "approveSelected",
  "mod+,": "settings",
};

export const GO_KEYS: Record<string, CommandId> = {
  i: "goInbox",
  s: "goStarred",
  d: "goDrafts",
  t: "goSent",
  e: "goDone",
  f: "goFollowUp",
  h: "goReminders",
  u: "goUnsubscribed",
  ";": "goSnippets",
  "!": "goSpam",
  "#": "goTrash",
  a: "goAll",
  q: "goAgentDrafts",
  p: "goAgentProposals",
  l: "goLearning",
};

type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };

export function keyName(e: KeyLike): string {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("mod");
  if (e.shiftKey && /^[a-z]$|^enter$|^tab$|^1$/.test(k)) parts.push("shift");
  if (e.altKey) parts.push("alt");
  parts.push(k);
  return parts.join("+");
}
