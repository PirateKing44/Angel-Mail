"use client";
import { Fragment, useEffect, useState } from "react";
import type { Invite, InviteResponse } from "@/lib/types.ts";
import { api } from "./api.ts";
import { allowCalendarAccess } from "./calendarAccess.ts";

type Props = { invite: Invite; me: string; isPrimary: boolean; desktopApp: boolean };

const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10 < 4 ? n % 10 : 0] || "th"}`;

// "Friday, October 16th, 2026 at 11:30 AM – 12:00 PM EDT", in the reader's own time zone.
export function inviteWhen(inv: Invite): string {
  const s = new Date(inv.start);
  const e = new Date(inv.end);
  const day = (d: Date) =>
    `${d.toLocaleDateString("en-US", { weekday: "long", timeZone: inv.allDay ? "UTC" : undefined })}, ${d.toLocaleDateString("en-US", { month: "long", timeZone: inv.allDay ? "UTC" : undefined })} ${ordinal(inv.allDay ? d.getUTCDate() : d.getDate())}, ${inv.allDay ? d.getUTCFullYear() : d.getFullYear()}`;
  if (inv.allDay) {
    const last = new Date(inv.end - 86_400_000);
    return inv.end - inv.start > 86_400_000 ? `${day(s)} – ${day(last)} (all day)` : `${day(s)} (all day)`;
  }
  const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const zone = s.toLocaleTimeString("en-US", { timeZoneName: "short" }).split(" ").pop();
  const sameDay = s.toDateString() === e.toDateString();
  return sameDay ? `${day(s)} at ${time(s)} – ${time(e)} ${zone}` : `${day(s)} at ${time(s)} – ${day(e)} at ${time(e)} ${zone}`;
}

const URL_RE = /(https?:\/\/[^\s<>"]+)/g;

function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_RE).map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noreferrer">
            {part}
          </a>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

const MARK: Record<InviteResponse, string> = { accepted: "✓", tentative: "?", declined: "✕", needsAction: "" };
const CHOICES: { value: Exclude<InviteResponse, "needsAction">; label: string }[] = [
  { value: "accepted", label: "Yes" },
  { value: "tentative", label: "Maybe" },
  { value: "declined", label: "No" },
];

const appName = (url: string) =>
  /zoom\.us/i.test(url) ? "Zoom" : /meet\.google/i.test(url) ? "Google Meet" : /teams\.(microsoft|live)/i.test(url) ? "Teams" : /webex/i.test(url) ? "Webex" : "the meeting";

// An invitation shown as an event: RSVP, When, Where, Who, About.
// The answer is recorded on this inbox's Google Calendar, which tells the organizer.
export function InviteCard({ invite: inv, me, isPrimary, desktopApp }: Props) {
  const cancelled = inv.method === "CANCEL" || inv.status === "CANCELLED";
  const meAttending = inv.attendees.some((a) => a.self);
  const canAnswer = !cancelled && inv.method === "REQUEST" && meAttending && !!inv.uid;
  const [answer, setAnswer] = useState<InviteResponse | null>(inv.myStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsAccess, setNeedsAccess] = useState(false);
  const [more, setMore] = useState(false);

  // The email shows the answer as of when it was sent; the calendar has the current one.
  useEffect(() => {
    if (!canAnswer) return;
    let live = true;
    api<{ found: boolean; status: InviteResponse | null }>(`/api/rsvp?uid=${encodeURIComponent(inv.uid)}`)
      .then((r) => live && r.found && r.status && setAnswer(r.status))
      .catch((e: Error) => live && /calendar access/i.test(e.message) && setNeedsAccess(true));
    return () => {
      live = false;
    };
  }, [inv.uid, canAnswer, me]);

  const respond = async (value: Exclude<InviteResponse, "needsAction">) => {
    const before = answer;
    setAnswer(value);
    setBusy(true);
    setError("");
    try {
      const r = await api<{ status: InviteResponse }>("/api/rsvp", { method: "POST", json: { uid: inv.uid, response: value } });
      setAnswer(r.status);
    } catch (e) {
      setAnswer(before);
      const msg = (e as Error).message;
      if (/calendar access/i.test(msg)) setNeedsAccess(true);
      else setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const where = [...new Set([...inv.location.split(/;\s*|\n/), inv.conferenceUrl].map((w) => w.trim()).filter(Boolean))];
  const people = [...inv.attendees].sort((a, b) => Number(b.self) - Number(a.self));
  if (inv.organizer && !people.some((p) => p.email === inv.organizer!.email)) people.push({ ...inv.organizer, status: "accepted", self: false });
  const shown = people.slice(0, 8);
  const s = new Date(inv.start);
  const long = inv.description.length > 280 || inv.description.split("\n").length > 6;

  return (
    <div className={cancelled ? "invite cancelled" : "invite"}>
      <div className="invite-banner">
        <div className="invite-date">
          <span>{s.toLocaleDateString("en-US", { month: "short", timeZone: inv.allDay ? "UTC" : undefined })}</span>
          <strong>{inv.allDay ? s.getUTCDate() : s.getDate()}</strong>
          <span>{s.toLocaleDateString("en-US", { weekday: "short", timeZone: inv.allDay ? "UTC" : undefined })}</span>
        </div>
        <div className="invite-title">
          <strong>{inv.summary}</strong>
          <span>{cancelled ? "Canceled" : inv.allDay ? "All day" : `${s.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · ${Math.round((inv.end - inv.start) / 60_000)} min`}</span>
        </div>
        {inv.conferenceUrl && !cancelled && (
          <a className="btn invite-join" href={inv.conferenceUrl} target="_blank" rel="noreferrer">
            Join {appName(inv.conferenceUrl)}
          </a>
        )}
      </div>
      <dl className="invite-rows">
        {canAnswer && (
          <>
            <dt>Going?</dt>
            <dd className="invite-rsvp">
              {CHOICES.map((c) => (
                <button key={c.value} className={answer === c.value ? "on" : ""} disabled={busy} onClick={() => respond(c.value)}>
                  {c.label}
                </button>
              ))}
              {needsAccess && (
                <button className="link-btn invite-access" onClick={() => allowCalendarAccess(me, isPrimary, desktopApp)}>
                  Allow calendar access to answer
                </button>
              )}
            </dd>
          </>
        )}
        <dt>When</dt>
        <dd>{inviteWhen(inv)}</dd>
        {where.length > 0 && (
          <>
            <dt>Where</dt>
            <dd className="invite-where">
              {where.map((w, i) => (
                <div key={i}>
                  <Linked text={w} />
                </div>
              ))}
            </dd>
          </>
        )}
        {shown.length > 0 && (
          <>
            <dt>Who</dt>
            <dd className="invite-who">
              {shown.map((p, i) => (
                <span key={p.email} title={`${p.email} · ${p.status === "needsAction" ? "no answer yet" : p.status}`}>
                  {p.self ? "Me" : p.name || p.email}
                  {MARK[p.self && answer ? answer : p.status] && <em className={`rsvp-${p.self && answer ? answer : p.status}`}>{MARK[p.self && answer ? answer : p.status]}</em>}
                  {inv.organizer?.email === p.email && <span className="muted"> (organizer)</span>}
                  {i < shown.length - 1 || people.length > shown.length ? ", " : ""}
                </span>
              ))}
              {people.length > shown.length && <span className="muted">and {people.length - shown.length} more</span>}
            </dd>
          </>
        )}
        {inv.description && (
          <>
            <dt>About</dt>
            <dd className={long && !more ? "invite-about clamp" : "invite-about"}>
              <Linked text={inv.description} />
              {long && (
                <button className="link-btn invite-more" onClick={() => setMore((v) => !v)}>
                  {more ? "Show less" : "Show more"}
                </button>
              )}
            </dd>
          </>
        )}
      </dl>
      {error && <div className="schedule-error invite-error">{error}</div>}
    </div>
  );
}
