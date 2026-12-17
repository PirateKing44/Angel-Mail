"use client";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { AutoRemind, RemindCondition, ReminderSettings as Settings } from "@/lib/remind.ts";
import { api } from "./api.ts";

const AUTO: { id: AutoRemind; label: string }[] = [
  { id: "follow_up", label: "All messages that need a follow-up" },
  { id: "external", label: "All messages with an external recipient" },
  { id: "none", label: "No messages" },
];

// Settings → Reminders (docs/SPEC.md). One set for all your inboxes.
export function ReminderSettings({ initial, onClose }: { initial: Settings; onClose: (saved?: Settings) => void }) {
  const [s, setS] = useState<Settings>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const time = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;

  const save = async () => {
    setSaving(true);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || s.tz;
      onClose(await api<Settings>("/api/reminders/settings", { method: "PUT", json: { ...s, tz } }));
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="overlay sig-overlay"
      onMouseDown={() => onClose()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
      }}
    >
      <div className="sig-editor remind-settings" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sig-editor-head">
          <h2>Reminders</h2>
          <span className="muted">all your inboxes</span>
        </div>
        <h3>Default Reminder</h3>
        <p className="muted">For Auto Reminders and when no date or time is specified, remind me:</p>
        <div className="remind-default">
          in
          <input type="number" min={1} max={60} value={s.days} onChange={(e) => setS({ ...s, days: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} />
          days at
          <input
            type="time"
            value={time}
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (Number.isFinite(h) && Number.isFinite(m)) setS({ ...s, hour: h, minute: m });
            }}
          />
          <select value={s.condition} onChange={(e) => setS({ ...s, condition: e.target.value as RemindCondition })}>
            <option value="no_reply">if no reply</option>
            <option value="always">regardless</option>
          </select>
        </div>
        <h3>When no one replies</h3>
        <p className="muted">Your sent email comes back to:</p>
        <label className="remind-radio">
          <input type="radio" name="followUps" checked={s.followUps !== "inbox"} onChange={() => setS({ ...s, followUps: "folder" })} />
          The Follow up folder (keeps the Inbox for mail that came in)
        </label>
        <label className="remind-radio">
          <input type="radio" name="followUps" checked={s.followUps === "inbox"} onChange={() => setS({ ...s, followUps: "inbox" })} />
          The Inbox
        </label>
        <h3>Auto Reminders</h3>
        <p className="muted">Automatically add your default reminder to these messages:</p>
        {AUTO.map((a) => (
          <label key={a.id} className="remind-radio">
            <input type="radio" name="auto" checked={s.auto === a.id} onChange={() => setS({ ...s, auto: a.id })} />
            {a.label}
          </label>
        ))}
        <label className="remind-check">
          <span>
            <strong>Weekdays Only</strong>
            <span className="muted">
              When reminders are set as a number of days, count weekdays only. A reminder set for 2 days on Friday returns on Tuesday.
            </span>
          </span>
          <input type="checkbox" checked={s.weekdaysOnly} onChange={(e) => setS({ ...s, weekdaysOnly: e.target.checked })} />
        </label>
        {error && <p className="danger">{error}</p>}
        <div className="sig-editor-foot">
          <button className="btn primary" disabled={saving} onClick={save}>
            {saving ? "Saving…" : "Save"} <kbd>⌘</kbd>
            <kbd>↵</kbd>
          </button>
          <button className="btn" onClick={() => onClose()}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
