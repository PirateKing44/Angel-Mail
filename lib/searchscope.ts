// Where a search looks (UI.18). Pure, shared by the server and the client; the iPhone app keeps the
// same rules in `SearchScope` (ios/SterlingMail/API/Models.swift), keep the two in step.
//
// A search starts in the folder that is open: searching from Spam looks in Spam, from Done in Done,
// from the Inbox in the Inbox. The bar under the search box widens it to another folder or to
// Everywhere (all mail, Spam and Trash too; Gmail's All Mail leaves those two out).

import { FOLDERS, type Folder } from "./types.ts";

export type SearchScope = Folder | "everywhere";

export const EVERYWHERE = "everywhere" as const;

// The choices always offered, in this order; the open folder goes first when it isn't one of them.
export const SCOPE_CHOICES: SearchScope[] = ["inbox", "done", "sent", "spam", "trash", EVERYWHERE];

// The folder a search starts in. Reminders aren't a mailbox folder (they are listed from the
// reminders table), so a search from there looks through All Mail; Scheduled emails are Gmail drafts.
export function scopeOf(folder: Folder): SearchScope {
  if (folder === "reminders") return "all";
  if (folder === "scheduled") return "drafts";
  return folder;
}

export function isScope(v: unknown): v is SearchScope {
  return v === EVERYWHERE || (typeof v === "string" && FOLDERS.some((f) => f.id === v && f.id !== "reminders" && f.id !== "scheduled"));
}

export function scopeLabel(scope: SearchScope): string {
  if (scope === EVERYWHERE) return "Everywhere";
  return FOLDERS.find((f) => f.id === scope)?.label || "All Mail";
}

// The chips under the search box, the starting scope first when it is not a standard choice.
export function scopeChoices(start: SearchScope): SearchScope[] {
  return SCOPE_CHOICES.includes(start) ? SCOPE_CHOICES : [start, ...SCOPE_CHOICES];
}

// What /api/threads is asked for: the folder to search in, and whether Spam and Trash count.
export function searchParams(scope: SearchScope): { folder: Folder; everywhere: boolean } {
  return scope === EVERYWHERE ? { folder: "all", everywhere: true } : { folder: scope, everywhere: false };
}

// The list's title while a search is shown: "“invoice” in Spam", "“invoice” everywhere".
export function searchTitle(q: string, scope: SearchScope): string {
  return scope === EVERYWHERE ? `“${q}” everywhere` : `“${q}” in ${scopeLabel(scope)}`;
}

// The line under the box before Enter: "Press Enter to search Spam."
export function searchHint(scope: SearchScope): string {
  return scope === EVERYWHERE ? "Press Enter to search everywhere, Spam and Trash too." : `Press Enter to search ${scopeLabel(scope)}.`;
}
