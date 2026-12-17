import "server-only";
import { googleFetch } from "./google.ts";
import { HttpError } from "./auth.ts";
import type { Person } from "./types.ts";
import { APP_NAME } from "./brand.ts";

export class CalendarAccessNeeded extends HttpError {
  constructor(public account: string) {
    super(403, `${APP_NAME} needs calendar access for ${account}.`);
  }
}

export type NewEvent = {
  summary: string;
  description: string;
  start: string; // local wall time "YYYY-MM-DDTHH:MM:SS"
  end: string;
  timezone: string;
  attendees: Person[];
  location?: string;
  conferenceData?: unknown; // e.g. zoomConferenceData(): shows as the event's video conferencing
  sendUpdates?: "all" | "none";
};

// Creates the event on the inbox's own primary calendar; Google emails the invitations.
export async function createCalendarEvent(account: string, e: NewEvent): Promise<{ id: string; htmlLink: string; hangoutLink: string }> {
  const qs = `sendUpdates=${e.sendUpdates || "all"}${e.conferenceData ? "&conferenceDataVersion=1" : ""}`;
  const r = await googleFetch(account, `https://www.googleapis.com/calendar/v3/calendars/primary/events?${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      summary: e.summary,
      description: e.description,
      location: e.location,
      start: { dateTime: e.start, timeZone: e.timezone },
      end: { dateTime: e.end, timeZone: e.timezone },
      attendees: e.attendees.map((p) => ({ email: p.email, displayName: p.name || undefined })),
      reminders: { useDefault: true },
      ...(e.conferenceData ? { conferenceData: e.conferenceData } : {}),
    }),
  });
  const j = (await r.json().catch(() => ({}))) as { id?: string; htmlLink?: string; hangoutLink?: string; error?: { message?: string; status?: string } };
  if (r.status === 403 && /insufficient|scope|permission/i.test(`${j.error?.message} ${j.error?.status}`)) throw new CalendarAccessNeeded(account);
  if (!r.ok || !j.id) throw new HttpError(r.status || 502, `Google Calendar: ${j.error?.message || r.statusText}`);
  return { id: j.id, htmlLink: j.htmlLink || "", hangoutLink: j.hangoutLink || "" };
}

export type DayEvent = { id: string; title: string; start: number; end: number; allDay: boolean; busy: boolean };

// The inbox's own events between two instants, for the meeting sheet's day view and its next free
// slot. Declined invitations and "free" (transparent) events don't block time.
export async function listCalendarEvents(account: string, from: number, to: number): Promise<DayEvent[]> {
  const qs = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250" });
  type Item = { id: string; summary?: string; status?: string; transparency?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string }; attendees?: GAttendee[] };
  const j = await calendarCall<{ items?: Item[] }>(account, `/events?${qs}`);
  return (j.items || [])
    .filter((e) => e.status !== "cancelled")
    .map((e) => {
      const allDay = !e.start?.dateTime;
      const start = Date.parse(e.start?.dateTime || `${e.start?.date}T00:00:00`);
      const end = Date.parse(e.end?.dateTime || `${e.end?.date}T00:00:00`);
      const declined = e.attendees?.some((a) => a.self && a.responseStatus === "declined");
      return { id: e.id, title: e.summary || "(No title)", start, end, allDay, busy: !allDay && !declined && e.transparency !== "transparent" };
    })
    .filter((e) => Number.isFinite(e.start) && Number.isFinite(e.end));
}

// Read back and remove an event (the Schedule self-test uses these; nobody is notified).
export async function getCalendarEvent(account: string, id: string): Promise<Record<string, unknown>> {
  const r = await googleFetch(account, `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`);
  return (await r.json()) as Record<string, unknown>;
}

export async function deleteCalendarEvent(account: string, id: string): Promise<boolean> {
  const r = await googleFetch(account, `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}?sendUpdates=none`, {
    method: "DELETE",
  });
  return r.ok || r.status === 410;
}

type GAttendee = { email?: string; self?: boolean; responseStatus?: string; [k: string]: unknown };
type GEvent = { id: string; status?: string; attendees?: GAttendee[]; htmlLink?: string };

async function calendarCall<T>(account: string, path: string, init?: RequestInit): Promise<T> {
  const r = await googleFetch(account, `https://www.googleapis.com/calendar/v3/calendars/primary${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...((init?.headers as Record<string, string> | undefined) || {}) },
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; status?: string } };
  if (r.status === 403 && /insufficient|scope|permission/i.test(`${j.error?.message} ${j.error?.status}`)) throw new CalendarAccessNeeded(account);
  if (!r.ok) throw new HttpError(r.status || 502, `Google Calendar: ${j.error?.message || r.statusText}`);
  return j;
}

// The inbox's own copy of an invitation, found by the iCalUID in the email. Google adds
// invitations to the guest's calendar on arrival, so this is how a reply is recorded.
async function findInvite(account: string, uid: string): Promise<GEvent | null> {
  const j = await calendarCall<{ items?: GEvent[] }>(account, `/events?iCalUID=${encodeURIComponent(uid)}&maxResults=5`);
  return (j.items || []).find((e) => e.status !== "cancelled") || j.items?.[0] || null;
}

export type Rsvp = "accepted" | "tentative" | "declined" | "needsAction";

export async function inviteStatus(account: string, uid: string): Promise<{ found: boolean; status: Rsvp | null; link: string }> {
  const ev = await findInvite(account, uid);
  if (!ev) return { found: false, status: null, link: "" };
  const me = ev.attendees?.find((a) => a.self || a.email?.toLowerCase() === account.toLowerCase());
  return { found: true, status: (me?.responseStatus as Rsvp) || null, link: ev.htmlLink || "" };
}

// Sets this inbox's answer on the event; Google tells the organizer (sendUpdates=all).
export async function respondToInvite(account: string, uid: string, response: Exclude<Rsvp, "needsAction">): Promise<{ status: Rsvp }> {
  const ev = await findInvite(account, uid);
  if (!ev) throw new HttpError(404, "This invitation isn't on your Google Calendar, so there's nothing to answer. It may have been deleted or sent to another address.");
  const isMe = (a: GAttendee) => !!a.self || a.email?.toLowerCase() === account.toLowerCase();
  const attendees = (ev.attendees || []).map((a) => (isMe(a) ? { ...a, responseStatus: response } : a));
  if (!attendees.some(isMe)) attendees.push({ email: account, responseStatus: response });
  const saved = await calendarCall<GEvent>(account, `/events/${encodeURIComponent(ev.id)}?sendUpdates=all`, { method: "PATCH", body: JSON.stringify({ attendees }) });
  const me = saved.attendees?.find((a) => a.self || a.email?.toLowerCase() === account.toLowerCase());
  return { status: (me?.responseStatus as Rsvp) || response };
}
