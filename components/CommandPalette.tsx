"use client";
import { useMemo, useState } from "react";
import { paletteCommands, type CommandId } from "./commands.ts";
import { Icon } from "./icons.tsx";
import { APP_NAME } from "@/lib/brand.ts";

export function CommandPalette({ onRun, onClose, conversation, spam }: { onRun: (id: CommandId) => void; onClose: () => void; conversation: boolean; spam: boolean }) {
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const list = useMemo(() => paletteCommands(query, { conversation, spam }), [query, conversation, spam]);
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-title">
          <Icon name="bolt" size={14} /> {APP_NAME} Command
        </div>
        <input
          autoFocus
          value={query}
          placeholder='Try "done", "snippet", "sent"'
          onChange={(e) => (setQuery(e.target.value), setIdx(0))}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(i + 1, list.length - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(i - 1, 0)));
            else if (e.key === "Enter" && list[idx]) (e.preventDefault(), onRun(list[idx].id));
            else if (e.key === "Escape") (e.preventDefault(), onClose());
          }}
        />
        <div className="palette-list">
          {list.map((c, i) => (
            <button key={c.id} className={i === idx ? "palette-item active" : "palette-item"} onMouseEnter={() => setIdx(i)} onClick={() => onRun(c.id)}>
              <span>{c.label}</span>
              <span className="keys">
                {c.keys.map((k, j) => (k === "then" ? <span key={j} className="then">then</span> : <kbd key={j}>{k}</kbd>))}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
