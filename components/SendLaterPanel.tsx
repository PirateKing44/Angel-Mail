"use client";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { parseSendTime, pickedTime, pickerValues, sendLaterPresets, sendTimeProblem, sendTimeText, MORNING } from "@/lib/sendlater.ts";
import { wallIn, zoned } from "@/lib/remind.ts";
import { Icon } from "./icons.tsx";

type Props = {
  tz: string; // the writer's time zone (Settings → Reminders)
  current?: number | null; // the time it is scheduled for now, when it was
  onPick: (at: number) => void;
  onClose: () => void;
};

type Item = { key: string; label: string; detail: string; at: number };

// Send later (⌘⇧L, roadmap UI.14): dark like ⌘K and Remind me. A typed time ("tomorrow 8am",
// "fri 3pm", "dec 1"), the quick picks, or an exact day and time from the date and time pickers.
export function SendLaterPanel({ tz, current, onPick, onClose }: Props) {
  const now = useMemo(() => Date.now(), []);
  const [text, setText] = useState("");
  const [idx, setIdx] = useState(0);
  // The pickers start at the time it had, else tomorrow at 8:00 AM.
  const start = useMemo(() => {
    if (current && current > now) return pickerValues(current, tz);
    const w = wallIn(now + 86_400_000, tz);
    return pickerValues(zoned(w.y, w.m, w.d, MORNING.h, MORNING.mi, tz), tz);
  }, [current, now, tz]);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const exact = pickedTime(date, time, tz);
  const exactProblem = exact === null ? "Pick a day and a time" : exact <= Date.now() ? "That time has already passed" : sendTimeProblem(exact, Date.now());

  const items: Item[] = useMemo(() => {
    if (text.trim()) {
      const p = parseSendTime(text, now, tz);
      return p ? [{ key: "typed", label: p.label, detail: sendTimeText(p.at, now, tz), at: p.at }] : [];
    }
    return sendLaterPresets(now, tz).map((p) => ({ key: p.key, label: p.label, detail: sendTimeText(p.at, now, tz), at: p.at }));
  }, [text, now, tz]);

  const today = pickerValues(now, tz).date;

  return createPortal(
    <div className="overlay remind-overlay" onMouseDown={onClose}>
      <div
        className="palette remind send-later"
        role="dialog"
        aria-label="Send later"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          const inPicker = (e.target as HTMLElement).closest(".send-later-exact");
          if (e.key === "Escape") (e.preventDefault(), onClose());
          else if (inPicker) {
            if (e.key === "Enter" && exact !== null && !exactProblem) (e.preventDefault(), onPick(exact));
          } else if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(i + 1, items.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(i - 1, 0)));
          else if (e.key === "Enter") {
            e.preventDefault();
            const it = items[idx];
            if (it) onPick(it.at);
          }
        }}
      >
        <div className="palette-title remind-title">
          <Icon name="send" size={14} /> Send later
          {current && current > now && <span className="remind-now">now: {sendTimeText(current, now, tz)}</span>}
        </div>
        <div className="remind-input">
          <input autoFocus value={text} placeholder="Try: tomorrow 8am, fri 3pm, dec 1" onChange={(e) => (setText(e.target.value), setIdx(0))} />
        </div>
        <div className="palette-list">
          {items.map((it, i) => (
            <button key={it.key} className={i === idx ? "palette-item active" : "palette-item"} onMouseEnter={() => setIdx(i)} onClick={() => onPick(it.at)}>
              <span>{it.label}</span>
              <span className="remind-when">{it.detail}</span>
            </button>
          ))}
          {!items.length && <div className="palette-item muted">Not a time yet. Try “tomorrow 8am”, “monday 9:30am” or “dec 1”.</div>}
        </div>
        <div className="send-later-exact">
          <span className="send-later-label">Pick a day and time</span>
          <div className="send-later-fields">
            <input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} aria-label="Day" />
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
            <button className="btn primary" disabled={exact === null || !!exactProblem} onClick={() => exact !== null && onPick(exact)}>
              Schedule
            </button>
          </div>
          <span className="send-later-note">{exactProblem || `${sendTimeText(exact!, now, tz)} · ${tz.replace(/_/g, " ")}`}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
