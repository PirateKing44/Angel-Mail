"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Person, Thread } from "@/lib/types.ts";
import { addMinutes, meetingPrefill, minutesBetween, nextFreeSlot, whenLabel, type Video } from "@/lib/meeting.ts";
import { wallIn, zoned } from "@/lib/remind.ts";
import { api } from "./api.ts";
import { GuestInput, validEmail } from "./GuestInput.tsx";
import { useZoom } from "./zoom.ts";
import { allowCalendarAccess } from "./calendarAccess.ts";
import { Icon } from "./icons.tsx";
import { APP_NAME } from "@/lib/brand.ts";

type Props = {
  thread: Thread;
  me: string; // the inbox the conversation is in: the event goes on its calendar
  mine: Set<string>; // all of the owner's inboxes, left out of the guests
  accounts: { email: string; name: string; primary: boolean }[]; // the inboxes the invite can come from
  isPrimary: boolean;
  desktopApp: boolean;
  onClose: () => void;
  onDone: (msg: string) => void;
};

type DayEvent = { id: string; title: string; start: number; end: number; allDay: boolean; busy: boolean };

const ZONES = [
  ["America/New_York", "Eastern"],
  ["America/Chicago", "Central"],
  ["America/Denver", "Mountain"],
  ["America/Phoenix", "Arizona"],
  ["America/Los_Angeles", "Pacific"],
  ["Pacific/Honolulu", "Hawaii"],
  ["Europe/London", "London"],
  ["Europe/Paris", "Central Europe"],
  ["Asia/Kolkata", "India"],
  ["Australia/Sydney", "Sydney"],
  ["UTC", "UTC"],
];
const zoneName = (tz: string) => ZONES.find((z) => z[0] === tz)?.[1] || tz.split("/").pop()!.replace(/_/g, " ");
const zoneAbbr = (tz: string, at: number) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(at)).find((p) => p.type === "timeZoneName")?.value || tz;
const pad = (n: number) => String(n).padStart(2, "0");
const label1 = (p: Person) => p.name || p.email;
const LENGTHS: [number, string][] = [
  [15, "15 min"],
  [30, "30 min"],
  [60, "1 hr"],
  [90, "90 min"],
  [120, "2 hr"],
];
const DAY_FROM = 7; // the day view shows 7 AM to 9 PM
const DAY_TO = 21;
const HOUR_PX = 40;

// Create a Meeting (B, or "Create a Meeting" in ⌘K): create an event from a conversation.
// A panel docked on the right, already filled in from the thread: everyone on it as guests, the time
// someone proposed ("next Wednesday at 1:00 pm", marked "From the email") or the next free slot, a
// place if one was named, and a day view of that date with what's already on the calendar. Every
// field can be changed before anything is sent; Google Calendar emails the invitations.
export function SchedulePanel({ thread, me, mine, accounts, isPrimary, desktopApp, onClose, onDone }: Props) {
  const localTz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const prefill = useMemo(() => meetingPrefill(thread.subject, thread.messages, mine, localTz), [thread, mine, localTz]);
  const people = prefill.guests;
  const first = useMemo(() => {
    if (prefill.when) {
      const start = prefill.when.time || "10:00";
      const end = prefill.when.end && prefill.when.time ? prefill.when.end : addMinutes(prefill.when.date, start, 30).time;
      return { date: prefill.when.date, start, end, timed: !!prefill.when.time };
    }
    const tomorrow = wallIn(Date.now() + 86_400_000, localTz);
    return { date: `${tomorrow.y}-${pad(tomorrow.m)}-${pad(tomorrow.d)}`, start: "10:00", end: "10:30", timed: false };
  }, [prefill, localTz]);

  const [title, setTitle] = useState(prefill.title);
  const [guests, setGuests] = useState<Person[]>(people);
  const [date, setDate] = useState(first.date);
  const [start, setStart] = useState(first.start);
  const [end, setEnd] = useState(first.end);
  const [timezone, setTimezone] = useState(prefill.when?.timezone || localTz);
  const [video, setVideoState] = useState<Video>(prefill.video);
  const videoPicked = useRef(false);
  const setVideo = (v: Video) => ((videoPicked.current = true), setVideoState(v));
  // Connect Zoom (UI.24): Zoom chosen without a Zoom connection shows the button. Zoom picked only by
  // default (the email didn't name it) becomes Google Meet until Zoom is connected.
  const zoom = useZoom();
  const zoomBlocked = video === "zoom" && !!zoom.status && !zoom.status.usable;
  useEffect(() => {
    if (zoom.status && !zoom.status.usable && !videoPicked.current && prefill.video === "zoom" && !prefill.place.video) setVideoState("meet");
  }, [zoom.status, prefill]);
  const [location, setLocation] = useState(prefill.place.location);
  const [note, setNote] = useState("");
  // The inbox whose calendar the event goes on and who the invite comes from: the conversation's
  // inbox unless the owner picks another of theirs.
  const [sender, setSender] = useState(me);
  const asSender = { headers: { "x-sm-account": sender } };
  // Where the time came from: the email's words, the next free slot, or the owner.
  const [source, setSource] = useState<"email" | "free" | "edited" | "default">(prefill.when ? "email" : "default");
  const [events, setEvents] = useState<DayEvent[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsAccess, setNeedsAccess] = useState(false);
  const dayRef = useRef<HTMLDivElement>(null);

  const endDate = end > start ? date : addMinutes(date, "00:00", 24 * 60).date;
  const minutes = minutesBetween(date, start, endDate, end);
  const tzZones = useMemo(() => {
    const list = ZONES.map((z) => z[0]);
    for (const z of [localTz, prefill.when?.timezone]) if (z && !list.includes(z)) list.unshift(z);
    return list;
  }, [localTz, prefill]);

  // No time in the email (or only a day): take the first free half hour on the owner's calendar.
  useEffect(() => {
    if (prefill.when?.time) return;
    let live = true;
    const from = prefill.when ? zoned(...(prefill.when.date.split("-").map(Number) as [number, number, number]), 0, 0, timezone) : Date.now();
    const to = from + (prefill.when ? 86_400_000 : 14 * 86_400_000);
    api<{ events: DayEvent[] }>(`/api/events?from=${from}&to=${to}`, asSender)
      .then((r) => {
        if (!live) return;
        const slot = nextFreeSlot(r.events.filter((e) => e.busy), Math.max(Date.now(), from - 3_600_000), 30, timezone);
        if (prefill.when && slot.date !== prefill.when.date) return; // that day is full: keep 10:00
        setDate(slot.date);
        setStart(slot.time);
        setEnd(addMinutes(slot.date, slot.time, 30).time);
        setSource(prefill.when ? "email" : "free");
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The day view: what's already on the calendar that day.
  useEffect(() => {
    let live = true;
    const [y, m, d] = date.split("-").map(Number);
    const from = zoned(y, m, d, 0, 0, timezone);
    setEvents(null);
    setNeedsAccess(false);
    api<{ events: DayEvent[] }>(`/api/events?from=${from}&to=${from + 86_400_000}`, asSender)
      .then((r) => live && setEvents(r.events))
      .catch((e) => {
        if (!live) return;
        setEvents([]);
        if (/calendar access/i.test((e as Error).message)) setNeedsAccess(true);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, timezone, sender]);

  // Keep the new meeting in view.
  useEffect(() => {
    const el = dayRef.current;
    if (!el) return;
    const [h] = start.split(":").map(Number);
    el.scrollTop = Math.max(0, (h - DAY_FROM - 2) * HOUR_PX);
  }, [start, date]);

  const edited = () => source !== "edited" && setSource("edited");
  const moveStart = (t: string) => {
    if (!/^\d{2}:\d{2}$/.test(t)) return;
    // The end moves with the start, keeping the length (as Calendar does).
    setEnd(addMinutes(date, t, minutes > 0 ? minutes : 30).time);
    setStart(t);
    edited();
  };
  const moveDay = (n: number) => {
    setDate(addMinutes(date, "00:00", n * 24 * 60).date);
    edited();
  };

  const create = async () => {
    const bad = guests.find((g) => !validEmail(g.email));
    if (bad) return setError(`"${bad.email}" isn't an email address. Remove it or fix it.`);
    if (minutes < 5) return setError("The meeting has to end after it starts.");
    if (zoomBlocked) return setError(zoom.status?.canConnect ? "Connect Zoom first, or pick Google Meet." : "Zoom isn't set up on this server. Pick Google Meet or no video.");
    setBusy(true);
    setError("");
    try {
      const r = await api<{ eventLink: string; joinUrl: string | null }>("/api/events", {
        ...asSender,
        method: "POST",
        json: { title, date, time: start, endDate, endTime: end, timezone, guests: guests.map((g) => (g.name ? `${g.name} <${g.email}>` : g.email)), video, location, note },
      });
      const n = guests.length;
      const who = n ? `Invites sent to ${n} ${n === 1 ? "guest" : "guests"}.` : "No guests invited.";
      onDone(`Meeting created${video === "zoom" && r.joinUrl ? " with Zoom" : video === "meet" && r.joinUrl ? " with Google Meet" : ""}. ${who}`);
    } catch (e) {
      const msg = (e as Error).message;
      if (/calendar access/i.test(msg)) setNeedsAccess(true);
      if (/zoom/i.test(msg)) zoom.refresh();
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const allowAccess = () => allowCalendarAccess(sender, sender === me ? isPrimary : !!accounts.find((a) => a.email === sender)?.primary, desktopApp);
  const setLength = (n: number) => {
    setEnd(addMinutes(date, start, n).time);
    edited();
  };

  // Day view geometry, in the meeting's time zone.
  const [y, mo, d] = date.split("-").map(Number);
  const dayStartMs = zoned(y, mo, d, 0, 0, timezone);
  const top = (ms: number) => {
    const mins = (ms - dayStartMs) / 60_000;
    return Math.max(0, Math.min((DAY_TO - DAY_FROM) * 60, mins - DAY_FROM * 60)) * (HOUR_PX / 60);
  };
  const [sh, sm] = start.split(":").map(Number);
  const newTop = ((sh - DAY_FROM) * 60 + sm) * (HOUR_PX / 60);
  const newHeight = Math.max(14, (minutes > 0 ? minutes : 30) * (HOUR_PX / 60));
  const timed = (events || []).filter((e) => !e.allDay && e.end > dayStartMs && e.start < dayStartMs + 86_400_000);
  const allDay = (events || []).filter((e) => e.allDay);
  const clash = timed.some((e) => e.busy && e.start < zoned(y, mo, d, sh, sm, timezone) + minutes * 60_000 && e.end > zoned(y, mo, d, sh, sm, timezone));
  const dayTitle = new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

  return (
    <div className="overlay meet-overlay" onMouseDown={onClose}>
      <aside
        className="meet"
        role="dialog"
        aria-label="Create a meeting"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") create();
        }}
      >
        <div className="meet-scroll">
          <div className="meet-head">
            <input className="meet-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" aria-label="Title" />
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <Icon name="close" size={15} />
            </button>
          </div>

          <div className="meet-row meet-guests">
            <Icon name="person" size={15} />
            <GuestInput guests={guests} onChange={setGuests} suggestions={people} placeholder="Enter name or email" />
          </div>

          <div className="meet-row meet-when">
            <Icon name="clock" size={15} />
            <div className="meet-col">
              <input className="meet-date" type="date" value={date} aria-label="Date" onChange={(e) => e.target.value && (setDate(e.target.value), edited())} />
              <div className="meet-times">
                <input type="time" value={start} step={300} aria-label="Starts" onChange={(e) => moveStart(e.target.value)} />
                <span className="muted">–</span>
                <input type="time" value={end} step={300} aria-label="Ends" onChange={(e) => e.target.value && (setEnd(e.target.value), edited())} />
              </div>
              <div className="meet-lengths" role="radiogroup" aria-label="Length">
                {LENGTHS.map(([n, l]) => (
                  <button key={n} role="radio" aria-checked={minutes === n} className={minutes === n ? "on" : ""} onClick={() => setLength(n)}>
                    {l}
                  </button>
                ))}
              </div>
              <div className="meet-sub">
                <select value={timezone} aria-label="Time zone" onChange={(e) => (setTimezone(e.target.value), edited())}>
                  {tzZones.map((z) => (
                    <option key={z} value={z}>
                      {zoneName(z)} ({zoneAbbr(z, dayStartMs + 12 * 3_600_000)})
                    </option>
                  ))}
                </select>
                {(minutes <= 0 || !LENGTHS.some(([n]) => n === minutes)) && <span className="muted small">{minutes > 0 ? (minutes % 60 ? `${minutes} min` : `${minutes / 60} hr`) : "ends before it starts"}</span>}
              </div>
              {source === "email" && prefill.when && (
                <span className="meet-from" title={`${APP_NAME} read this from the email. Check it before sending.`}>
                  <Icon name="bolt" size={11} /> From the email: “{prefill.when.phrase}”{!prefill.when.time ? " (no time given)" : ""}
                </span>
              )}
              {source === "free" && (
                <span className="meet-from free">
                  <Icon name="calendar" size={11} /> No time in the email: next free slot
                </span>
              )}
            </div>
          </div>

          <div className="meet-row meet-video">
            <Icon name="video" size={15} />
            <div className="meet-seg" role="radiogroup" aria-label="Video">
              {(
                [
                  ["none", "None"],
                  ["meet", "Google Meet"],
                  ["zoom", "Zoom"],
                ] as [Video, string][]
              ).map(([v, l]) => (
                <button key={v} role="radio" aria-checked={video === v} className={video === v ? "on" : ""} onClick={() => setVideo(v)}>
                  {v === "meet" && <span className="vbadge vb-meet">M</span>}
                  {v === "zoom" && <span className="vbadge vb-zoom">Z</span>}
                  {l}
                </button>
              ))}
            </div>
          </div>
          {zoomBlocked && (
            <div className="meet-zoom-connect">
              {zoom.status?.canConnect ? (
                <>
                  <span>Connect your Zoom account to add a Zoom link.</span>
                  <button className="btn primary" onClick={() => (setError(""), zoom.connect())}>
                    <span className="vbadge vb-zoom">Z</span> Connect Zoom
                  </button>
                </>
              ) : (
                <span>Zoom isn&apos;t set up on this server. Pick Google Meet or None.</span>
              )}
              {zoom.error && <span className="meet-clash">{zoom.error}</span>}
            </div>
          )}

          <div className="meet-row">
            <Icon name="pin" size={15} />
            <div className="meet-col">
              <input className="meet-input" aria-label="Location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Enter a location or room" />
              {location && location === prefill.place.location && (
                <span className="meet-from">
                  <Icon name="bolt" size={11} /> From the email
                </span>
              )}
            </div>
          </div>

          <label className="meet-row meet-notes">
            <Icon name="notes" size={15} />
            <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Enter agenda or notes" rows={2} />
          </label>

          <div className="meet-row meet-cal">
            <Icon name="calendar" size={15} />
            <div className="meet-col">
              <span className="meet-label">Invite from</span>
              {accounts.length > 1 ? (
                <select value={sender} aria-label="Invite from" onChange={(e) => setSender(e.target.value)}>
                  {accounts.map((a) => (
                    <option key={a.email} value={a.email}>
                      {a.name ? `${a.name} · ${a.email}` : a.email}
                      {a.email === me ? " (this conversation's inbox)" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <strong>{sender}</strong>
              )}
            </div>
          </div>

          <div className="meet-day">
            <div className="meet-day-head">
              <strong>{dayTitle}</strong>
              <button className="icon-btn" onClick={() => moveDay(-1)} aria-label="Day before">
                <Icon name="left" size={13} />
              </button>
              <button className="icon-btn" onClick={() => moveDay(1)} aria-label="Day after">
                <Icon name="right" size={13} />
              </button>
              <span className="spacer" />
              {clash && <span className="meet-clash">Overlaps another event</span>}
              <span className="muted small">{zoneAbbr(timezone, dayStartMs + 12 * 3_600_000)}</span>
            </div>
            {allDay.length > 0 && (
              <div className="meet-allday">
                {allDay.map((e) => (
                  <span key={e.id}>{e.title}</span>
                ))}
              </div>
            )}
            <div className="meet-grid" ref={dayRef}>
              <div
                className="meet-hours"
                style={{ height: (DAY_TO - DAY_FROM) * HOUR_PX }}
                onClick={(e) => {
                  // Click an empty spot to move the meeting there (to the half hour).
                  const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                  const mins = Math.floor(((e.clientY - r.top) / HOUR_PX) * 2) * 30 + DAY_FROM * 60;
                  moveStart(`${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`);
                }}
              >
                {Array.from({ length: DAY_TO - DAY_FROM }, (_, i) => (
                  <div key={i} className="meet-hour" style={{ top: i * HOUR_PX }}>
                    <span>{((DAY_FROM + i) % 12 || 12) + ((DAY_FROM + i) < 12 ? " am" : " pm")}</span>
                  </div>
                ))}
                {events === null && <div className="meet-loading muted small">Loading your calendar…</div>}
                {timed.map((e) => (
                  <div key={e.id} className={e.busy ? "meet-ev" : "meet-ev free"} style={{ top: top(e.start), height: Math.max(14, top(e.end) - top(e.start)) }} title={e.title}>
                    {e.title}
                  </div>
                ))}
                <div className="meet-ev new" style={{ top: newTop, height: newHeight }}>
                  {title || "New meeting"}
                </div>
              </div>
            </div>
          </div>

          {error && (
            <div className="schedule-error">
              {error}
              {needsAccess && (
                <button className="btn" onClick={allowAccess}>
                  Allow calendar access
                </button>
              )}
            </div>
          )}
          {!error && needsAccess && (
            <div className="schedule-error">
              {APP_NAME} can&apos;t see {sender}&apos;s calendar yet.
              <button className="btn" onClick={allowAccess}>
                Allow calendar access
              </button>
            </div>
          )}
          <p className="schedule-how muted small">
            {guests.length
              ? `${whenLabel(date, start, end)}. Google Calendar emails the invite from ${sender} to ${guests.length === 1 ? label1(guests[0]) : `all ${guests.length} guests`}${
                  video === "zoom" ? ", with a new Zoom link" : video === "meet" ? ", with a new Google Meet link" : ""
                }.`
              : `${whenLabel(date, start, end)}. No guests: the event goes on your calendar only.`}
          </p>
        </div>
        <div className="meet-foot">
          <button className="btn primary" disabled={busy} onClick={create}>
            {busy ? "Creating…" : guests.length ? "Save & send invites" : "Save"} <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <span className="meet-sender muted small" title="The invite comes from this inbox">
            from {sender}
          </span>
        </div>
      </aside>
    </div>
  );
}
