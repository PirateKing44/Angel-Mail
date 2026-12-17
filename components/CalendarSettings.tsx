"use client";
import { Card, Row } from "./SettingsCard.tsx";
import { useZoom } from "./zoom.ts";

// Settings → Calendar & video (UI.24): which video service new meetings can use, and Connect Zoom.
export function CalendarPage() {
  const zoom = useZoom();
  const s = zoom.status;
  const zoomNote = !s
    ? "Checking…"
    : s.connected
      ? `Connected as ${s.connected.email || "your Zoom account"}. New meetings get a Zoom link made in this account.`
      : s.server
        ? "Set up for this whole server: meetings get a Zoom link from the server's Zoom account."
        : s.canConnect
          ? "Connect your Zoom account so meetings you create get a Zoom link. You sign in to Zoom and allow it once."
          : "Zoom isn't set up on this server. Its owner adds a Zoom app first (README, Zoom).";
  return (
    <>
      <Card title="Video meetings">
        <Row
          title={
            <span className="cal-service">
              <span className="vbadge vb-zoom">Z</span> Zoom
            </span>
          }
          note={
            <>
              {zoomNote}
              {zoom.error && <span className="cal-error"> {zoom.error}</span>}
            </>
          }
        >
          {s?.connected ? (
            <button className="btn" onClick={zoom.disconnect}>
              Disconnect
            </button>
          ) : s?.canConnect ? (
            <button className="btn primary" onClick={zoom.connect}>
              Connect Zoom
            </button>
          ) : null}
        </Row>
        <Row
          title={
            <span className="cal-service">
              <span className="vbadge vb-meet">M</span> Google Meet
            </span>
          }
          note="Google Calendar makes a Meet link for each meeting. Nothing to connect."
        />
      </Card>
      <Card title="Calendar">
        <Row
          title="Where meetings go"
          note="On the Google Calendar of the inbox you send the invite from. Google emails the invitations. The first time, Google asks you to allow calendar access for that inbox."
        >
          <span className="muted small">
            Create a meeting: <kbd>B</kbd> in a conversation
          </span>
        </Row>
      </Card>
    </>
  );
}
