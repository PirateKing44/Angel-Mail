"use client";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { fullPresets, parseWhen, whenText, type RemindCondition, type ReminderSettings } from "@/lib/remind.ts";
import type { ReminderInfo } from "@/lib/types.ts";
import { Icon } from "./icons.tsx";

type Props = {
  settings: ReminderSettings;
  condition: RemindCondition; // where the switch starts: "if no reply" on your own sent mail
  current?: ReminderInfo | null; // the reminder already set, if any
  draft?: boolean; // from the composer: adds "Don't remind me"
  onPick: (at: number | null, condition: RemindCondition) => void;
  onRemove?: () => void;
  onClose: () => void;
};

type Item = { key: string; label: string; detail: string; run: () => void };

// The H panel (docs/SPEC.md): dark like ⌘K, a typed time ("Try: 8 am, 3 days, aug 7"),
// the "if no reply" / "regardless" switch, and the presets with their times.
export function RemindPanel({ settings, condition: start, current, draft, onPick, onRemove, onClose }: Props) {
  const [text, setText] = useState("");
  const [condition, setCondition] = useState<RemindCondition>(start);
  const [idx, setIdx] = useState(0);
  const now = useMemo(() => Date.now(), []);
  const tz = settings.tz;

  const items: Item[] = useMemo(() => {
    if (text.trim()) {
      const p = parseWhen(text, now, settings);
      return p ? [{ key: "typed", label: p.label, detail: whenText(p.at, now, tz), run: () => onPick(p.at, condition) }] : [];
    }
    const list: Item[] = fullPresets(now, settings).map((p) => ({ key: p.key, label: p.label, detail: whenText(p.at, now, tz), run: () => onPick(p.at, condition) }));
    if (current && current.status === "pending" && onRemove) list.push({ key: "remove", label: "remove reminder", detail: whenText(current.at, now, tz), run: onRemove });
    return list;
  }, [text, now, settings, tz, condition, current, onPick, onRemove]);

  const all = draft && !text.trim() ? [...items, { key: "off", label: "don't remind me", detail: "", run: () => onRemove?.() }] : items;

  return createPortal(
    <div className="overlay remind-overlay" onMouseDown={onClose}>
      <div
        className="palette remind"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(i + 1, all.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(i - 1, 0)));
          else if (e.key === "Enter") {
            e.preventDefault();
            all[idx]?.run();
          } else if (e.key === "Escape") (e.preventDefault(), onClose());
        }}
      >
        <div className="palette-title remind-title">
          <Icon name="clock" size={14} /> Remind me
          {current?.status === "pending" && <span className="remind-now">now: {whenText(current.at, now, tz)}</span>}
        </div>
        <div className="remind-input">
          <input
            autoFocus
            value={text}
            placeholder="Try: 8 am, 3 days, aug 7"
            onChange={(e) => (setText(e.target.value), setIdx(0))}
          />
          <select value={condition} onChange={(e) => setCondition(e.target.value as RemindCondition)} title="When it comes back">
            <option value="no_reply">if no reply</option>
            <option value="always">regardless</option>
          </select>
        </div>
        <div className="palette-list">
          {all.map((it, i) => (
            <button key={it.key} className={i === idx ? "palette-item active" : "palette-item"} onMouseEnter={() => setIdx(i)} onClick={it.run}>
              <span>{it.label}</span>
              <span className="remind-when">{it.detail}</span>
            </button>
          ))}
          {!all.length && <div className="palette-item muted">Not a time yet. Try “tomorrow 9am”, “3 days” or “dec 1”.</div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
