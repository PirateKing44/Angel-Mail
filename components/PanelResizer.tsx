"use client";
import { useEffect, useRef } from "react";
import { clampPanel, PANEL_DEFAULT, PANEL_STEP } from "@/lib/panelwidth.ts";

type Props = {
  width: number;
  onChange: (width: number) => void; // while dragging and on each arrow key
  onDone: (width: number) => void; // drag ended, key pressed or reset: save it
};

// The right panel's left edge: drag it to make the panel thinner or thicker, double-click to put it
// back to its usual width. Focusable as a separator, so ← → resize it from the keyboard too.
// Sits on the .app grid (absolutely placed at the panel's edge), so the panels themselves don't change.
export function PanelResizer({ width, onChange, onDone }: Props) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const last = useRef(width);
  last.current = width;

  // Room for the middle column and the panel: the window minus the rail and the folder panel.
  const room = (el: Element | null) => {
    const app = el?.closest(".app");
    const main = app?.querySelector(".main");
    if (!app || !main) return Infinity;
    return app.getBoundingClientRect().right - main.getBoundingClientRect().left;
  };

  // A smaller window keeps the panel within what fits.
  useEffect(() => {
    const fit = () => {
      const el = document.querySelector(".panel-resizer");
      const w = clampPanel(last.current, room(el));
      if (w !== last.current) onChange(w);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side panel"
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: width };
        document.body.classList.add("resizing-panel");
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        // The panel grows as the edge moves left.
        onChange(clampPanel(drag.current.w + drag.current.x - e.clientX, room(e.currentTarget)));
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("resizing-panel");
        onDone(last.current);
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        drag.current = null;
        document.body.classList.remove("resizing-panel");
        onDone(last.current);
      }}
      onDoubleClick={() => {
        const w = clampPanel(PANEL_DEFAULT, room(document.querySelector(".panel-resizer")));
        onChange(w);
        onDone(w);
      }}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? PANEL_STEP : e.key === "ArrowRight" ? -PANEL_STEP : 0;
        if (!step) return;
        e.preventDefault();
        e.stopPropagation(); // not the list's shortcuts
        const w = clampPanel(width + step, room(e.currentTarget));
        onChange(w);
        onDone(w);
      }}
    />
  );
}
