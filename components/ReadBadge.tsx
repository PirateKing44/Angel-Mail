"use client";
import { useState } from "react";
import type { OpenEvent, ReadStatus } from "@/lib/types.ts";
import { openDate } from "./format.ts";

const DEVICE_LABEL: Record<OpenEvent["device"], string> = {
  desktop: "Desktop",
  mobile: "Mobile",
  tablet: "Tablet",
  unknown: "Device hidden",
};

export function DeviceIcon({ device }: { device: OpenEvent["device"] }) {
  if (device === "mobile" || device === "tablet")
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" aria-label={DEVICE_LABEL[device]}>
        <rect x="4" y="1.5" width="8" height="13" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <circle cx="8" cy="12" r="0.9" fill="currentColor" />
      </svg>
    );
  if (device === "desktop")
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" aria-label="Desktop">
        <rect x="1.5" y="2.5" width="13" height="8.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M5.5 14h5M8 11v3" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    );
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-label="Device hidden">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 4.8v3.6M8 10.6v.6" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

// ✓ sent, not opened yet; ✓✓ opened. Two separate checks side by side so the pair reads at a glance.
export function Checks({ opened }: { opened: boolean }) {
  return (
    <svg width={opened ? 26 : 18} height="15" viewBox={opened ? "0 0 19 11" : "0 0 13 11"} className={opened ? "checks opened" : "checks"} aria-label={opened ? "Opened" : "Not opened yet"}>
      <path d="M1.2 6l3 3L10.2 2.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      {opened && <path d="M8.6 6l3 3L17.6 2.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    const path = x.pathname === "/" ? "" : x.pathname;
    const out = x.host.replace(/^www\./, "") + path;
    return out.length > 38 ? `${out.slice(0, 37)}…` : out;
  } catch {
    return u.slice(0, 38);
  }
}

// The ✓ / ✓✓ next to a sent message, with the hover card listing each open and link click.
// A click counts as read even when the reader's app did not load the tracking image.
export function ReadBadge({ status }: { status: ReadStatus }) {
  const [open, setOpen] = useState(false);
  const n = status.opens.length;
  const clicks = status.clicks || [];
  const seen = n > 0 || clicks.length > 0;
  const unseen = (status.copies || []).filter((c) => c.opens === 0 && !c.clicks);
  return (
    <span className="read-badge" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onClick={() => setOpen((v) => !v)}>
      <Checks opened={seen} />
      {open && (
        <span className="read-card" role="tooltip">
          {!seen ? (
            <>
              <strong>Not opened yet</strong>
              <span className="read-row muted">Sent {openDate(status.sentAt)}</span>
            </>
          ) : (
            <>
              {n > 0 && (
                <strong>
                  Opened {n} {n === 1 ? "time" : "times"}
                </strong>
              )}
              {status.opens.slice(0, 8).map((o, i) => (
                <span className="read-row" key={`o${i}`} title={`${DEVICE_LABEL[o.device]} · ${o.client}${o.ua ? `\n${o.ua}` : ""}`}>
                  <DeviceIcon device={o.device} />
                  <span>{o.who}</span>
                  <span className="muted">{openDate(o.openedAt)}</span>
                </span>
              ))}
              {n > 8 && <span className="read-row muted">+{n - 8} more</span>}
              {clicks.length > 0 && (
                <strong className="read-sub">
                  Clicked {clicks.length} {clicks.length === 1 ? "link" : "links"}
                </strong>
              )}
              {clicks.slice(0, 6).map((c, i) => (
                <span className="read-row" key={`c${i}`} title={`${DEVICE_LABEL[c.device]} · ${c.client}\n${c.url}`}>
                  <DeviceIcon device={c.device} />
                  <span>{c.who}</span>
                  <span className="read-link">{shortUrl(c.url)}</span>
                  <span className="muted">{openDate(c.clickedAt)}</span>
                </span>
              ))}
              {unseen.length > 0 && (status.copies || []).length > 1 && (
                <span className="read-row muted">Not opened yet: {unseen.map((c) => c.recipient.name || c.recipient.email).join(", ")}</span>
              )}
            </>
          )}
        </span>
      )}
    </span>
  );
}
