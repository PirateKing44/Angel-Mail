// Every file in a conversation, grouped by the day it was sent (UI.11): the right-hand panel's
// Files section, the "All files" sheet and their "Download all" zips. Pure, shared with the client,
// tested in test/threadfiles.test.ts.
import type { Attachment, Message, Person } from "./types.ts";
import { MAX_ZIP_FILES } from "./zip.ts";

export type ThreadFile = { attachment: Attachment; from: Person; fromMe: boolean; date: number };
export type FileDay = { day: string; date: number; files: ThreadFile[] };

const keyFormat = new Map<string, Intl.DateTimeFormat>();
// "2026-11-09" for the calendar day `ms` falls on in `timeZone` (default: this computer's).
export function dayKey(ms: number, timeZone?: string): string {
  const k = timeZone || "";
  let f = keyFormat.get(k);
  if (!f) keyFormat.set(k, (f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(new Date(ms));
}

// Newest day first; within a day, newest email first, each email's files in their own order.
// Reminder notes another app filed carry no files of anyone's.
export function filesByDay(messages: Message[], timeZone?: string): FileDay[] {
  const days = new Map<string, FileDay>();
  const sorted = messages.filter((m) => !m.reminderNote && m.attachments.length).sort((a, b) => b.date - a.date);
  for (const m of sorted) {
    const day = dayKey(m.date, timeZone);
    let g = days.get(day);
    if (!g) days.set(day, (g = { day, date: m.date, files: [] }));
    for (const a of m.attachments) g.files.push({ attachment: a, from: m.from, fromMe: m.fromMe, date: m.date });
  }
  return [...days.values()];
}

export const allFiles = (days: FileDay[]): ThreadFile[] => days.flatMap((d) => d.files);

// "Today", "Yesterday", "Tue, Nov 4", and the year once it isn't this one: "Mon, Dec 29, 2025".
export function dayLabel(ms: number, now: number, timeZone?: string): string {
  const day = dayKey(ms, timeZone);
  if (day === dayKey(now, timeZone)) return "Today";
  if (day === dayKey(now - 86_400_000, timeZone)) return "Yesterday";
  const sameYear = day.slice(0, 4) === dayKey(now, timeZone).slice(0, 4);
  return new Date(ms).toLocaleDateString("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// The zip's name: the subject and the day, "2025 Tax Returns - Nov 4.zip". The route cleans it again.
export function zipName(subject: string, label?: string): string {
  const base = (subject || "Attachments").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Attachments";
  return `${base}${label ? ` - ${label.replace(/,/g, "")}` : ""}.zip`;
}

// The inbox a file belongs to, read from its own link (?account=), so the zip asks the same one.
function accountOf(a: Attachment): string {
  const q = a.url.split("?")[1] || "";
  return new URLSearchParams(q).get("account") || "";
}

// GET /api/attachments/zip?files=<messageId>:<partId>,…&name=…[&account=…]
export function zipUrl(files: Attachment[], name: string): string {
  const q = new URLSearchParams();
  const account = files.map(accountOf).find(Boolean);
  if (account) q.set("account", account);
  q.set("files", files.map((a) => `${a.messageId}:${a.partId}`).join(","));
  q.set("name", name);
  return `/api/attachments/zip?${q.toString()}`;
}

export type FileRef = { messageId: string; partId: string };

// The route's reading of ?files=: Gmail-shaped ids only, each once, at most MAX_ZIP_FILES. null refuses.
export function parseFileRefs(param: string | null): FileRef[] | null {
  if (!param) return null;
  const seen = new Set<string>();
  const out: FileRef[] = [];
  for (const item of param.split(",")) {
    const m = /^([A-Za-z0-9_-]{1,64}):([0-9]+(?:\.[0-9]+)*)$/.exec(item.trim());
    if (!m) return null;
    const key = `${m[1]}:${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ messageId: m[1], partId: m[2] });
  }
  return out.length && out.length <= MAX_ZIP_FILES ? out : null;
}
