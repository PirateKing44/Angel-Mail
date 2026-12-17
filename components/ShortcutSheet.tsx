"use client";
import { useMemo, useState } from "react";
import { COMMANDS } from "./commands.ts";

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const sections = useMemo(() => {
    const ql = query.toLowerCase();
    const out = new Map<string, typeof COMMANDS>();
    for (const c of COMMANDS) {
      if (!c.keys.length || (ql && !c.label.toLowerCase().includes(ql))) continue;
      out.set(c.section, [...(out.get(c.section) || []), c]);
    }
    return [...out.entries()];
  }, [query]);
  return (
    <aside className="sheet" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}>
      <div className="sheet-head">
        <input autoFocus placeholder="Search shortcuts" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="icon-btn" onClick={onClose}>
          ×
        </button>
      </div>
      {sections.map(([section, cmds]) => (
        <section key={section}>
          <h3>{section}</h3>
          {cmds.map((c) => (
            <div key={c.id} className="sheet-row">
              <span>{c.label}</span>
              <span className="keys">
                {c.keys.map((k, j) => (k === "then" ? <span key={j} className="then">then</span> : <kbd key={j}>{k}</kbd>))}
              </span>
            </div>
          ))}
        </section>
      ))}
    </aside>
  );
}
