import { randomUUID } from "node:crypto";
import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { activeAccount } from "@/lib/accounts.ts";
import { parsePerson } from "@/lib/mime.ts";
import { createCalendarEvent, deleteCalendarEvent, getCalendarEvent, listCalendarEvents, CalendarAccessNeeded } from "@/lib/gcal.ts";
import { createZoomMeeting, deleteZoomMeeting, zoomConferenceData, zoomInvitation, zoomTokenFor } from "@/lib/zoom.ts";
import { oauthApp } from "@/lib/zoomconnect.ts";
import { zoomMissing } from "@/lib/zoomauth.ts";
import { addMinutes, meetConferenceData, minutesBetween, type Video } from "@/lib/meeting.ts";
import { validZone } from "@/lib/remind.ts";

type Body = {
  title?: string;
  date?: string;
  time?: string;
  endDate?: string;
  endTime?: string;
  durationMin?: number; // older clients: the length instead of an end
  timezone?: string;
  guests?: string[];
  video?: Video;
  zoom?: boolean; // older clients: true is video "zoom"
  location?: string;
  note?: string;
  test?: boolean;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

// The inbox's events between `from` and `to` (epoch ms), for the meeting sheet's day view and its
// next free slot.
export async function GET(req: Request) {
  try {
    const account = isDemo() ? "" : await activeAccount();
    const u = new URL(req.url);
    const from = Number(u.searchParams.get("from"));
    const to = Number(u.searchParams.get("to"));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 15 * 86_400_000) return Response.json({ error: "Bad range" }, { status: 400 });
    if (isDemo()) {
      // Two made-up meetings a day so the day view and the free-slot search have something to avoid.
      const events = [];
      for (let t = from - (from % 86_400_000); t < to; t += 86_400_000) {
        const day = new Date(t).toISOString().slice(0, 10);
        events.push({ id: `demo-a-${day}`, title: "Team standup", start: Date.parse(`${day}T14:00:00Z`), end: Date.parse(`${day}T14:30:00Z`), allDay: false, busy: true });
        events.push({ id: `demo-b-${day}`, title: "Lunch", start: Date.parse(`${day}T16:00:00Z`), end: Date.parse(`${day}T17:00:00Z`), allDay: false, busy: true });
      }
      return Response.json({ events: events.filter((e) => e.end > from && e.start < to) });
    }
    try {
      return Response.json({ account, events: await listCalendarEvents(account, from, to) });
    } catch (e) {
      if (e instanceof CalendarAccessNeeded) return Response.json({ error: e.message, needsCalendarAccess: true, account }, { status: 403 });
      throw e;
    }
  } catch (e) {
    return apiError(e);
  }
}

// Create a Meeting (B): a Google Calendar event on the current inbox's calendar (the inbox the
// conversation is in) with everyone invited; Google emails the invitations (sendUpdates=all).
// Video is one of: none; Google Meet (Calendar makes the link: conferenceData createRequest); or
// Zoom, set up as the event's conferencing (Calendar's "Join Zoom Meeting" button
// with ID and passcode), the link as the location unless one was given, and Zoom's full invitation
// in the description. If the calendar step fails, the Zoom meeting is removed again.
// `test: true` creates the event with no guests and no emails, reads it back, then deletes both.
export async function POST(req: Request) {
  try {
    const account = isDemo() ? "" : await activeAccount(); // signed-in check before anything else
    const b = (await req.json()) as Body;
    const title = String(b.title || "").trim() || "Meeting";
    const date = String(b.date || "");
    const time = String(b.time || "");
    if (!DATE.test(date) || !TIME.test(time)) return Response.json({ error: "Pick a date and time" }, { status: 400 });
    let endDate = String(b.endDate || "");
    let endTime = String(b.endTime || "");
    if (!DATE.test(endDate) || !TIME.test(endTime)) ({ date: endDate, time: endTime } = addMinutes(date, time, Number(b.durationMin) || 30));
    const duration = minutesBetween(date, time, endDate, endTime);
    if (duration < 5) return Response.json({ error: "The meeting has to end after it starts." }, { status: 400 });
    if (duration > 24 * 60) return Response.json({ error: "That's longer than a day. Check the end time." }, { status: 400 });
    const timezone = validZone(b.timezone) ? String(b.timezone) : "America/New_York";
    const guests = (b.guests || []).map((g) => parsePerson(String(g))).filter((p) => p.email.includes("@"));
    const video: Video = b.video === "meet" || b.video === "zoom" || b.video === "none" ? b.video : b.zoom ? "zoom" : "none";
    const location = String(b.location || "").trim().slice(0, 500);
    const note = String(b.note || "").trim();
    const start = `${date}T${time}:00`;
    const end = `${endDate}T${endTime}:00`;

    if (isDemo()) {
      const joinUrl = video === "zoom" ? "https://zoom.us/j/0000000000" : video === "meet" ? "https://meet.google.com/abc-defg-hij" : null;
      return Response.json({ ok: true, demo: true, eventLink: "https://calendar.google.com/", joinUrl, video });
    }

    // Zoom on the person's own account (Connect Zoom), else the server-wide app; neither: the panel's
    // Connect Zoom button (needsZoom).
    const zoomToken = video === "zoom" ? await zoomTokenFor(await requireEmail()) : null;
    if (video === "zoom" && !zoomToken) return Response.json({ error: zoomMissing(!!oauthApp()), needsZoom: true, canConnect: !!oauthApp() }, { status: 409 });
    const meeting = zoomToken ? await createZoomMeeting(zoomToken, { topic: title, start, durationMin: duration, timezone, agenda: note }) : null;
    try {
      const description = [note, meeting ? zoomInvitation(meeting, account) : ""].filter(Boolean).join("\n\n");
      const ev = await createCalendarEvent(account, {
        summary: title,
        description,
        start,
        end,
        timezone,
        attendees: b.test ? [] : guests,
        location: location || meeting?.joinUrl || undefined,
        conferenceData: meeting ? zoomConferenceData(meeting) : video === "meet" ? meetConferenceData(randomUUID()) : undefined,
        sendUpdates: b.test ? "none" : "all",
      });
      if (b.test) {
        const saved = await getCalendarEvent(account, ev.id);
        const removed = { event: await deleteCalendarEvent(account, ev.id), zoom: meeting && zoomToken ? await deleteZoomMeeting(zoomToken, meeting.id) : null };
        return Response.json({ ok: true, test: true, account, saved: { conferenceData: saved.conferenceData, location: saved.location, description: saved.description, hangoutLink: saved.hangoutLink }, removed });
      }
      return Response.json({ ok: true, account, id: ev.id, eventLink: ev.htmlLink, joinUrl: meeting?.joinUrl || ev.hangoutLink || null, video });
    } catch (e) {
      if (meeting && zoomToken) await deleteZoomMeeting(zoomToken, meeting.id);
      if (e instanceof CalendarAccessNeeded) return Response.json({ error: e.message, needsCalendarAccess: true, account }, { status: 403 });
      throw e;
    }
  } catch (e) {
    return apiError(e);
  }
}
