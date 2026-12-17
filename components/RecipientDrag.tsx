"use client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Person } from "@/lib/types.ts";
import type { RecipientField } from "@/lib/recipient.ts";

// Dragging a recipient's bubble between To, Cc and Bcc (or to another place in the same field).
// With a mouse the drag starts once the pointer moves a few pixels; with a finger or pen, after
// holding the bubble still for a moment (moving sooner scrolls as before). A copy of the bubble
// follows the pointer, the field under it is outlined and a bar shows where it will go; letting go
// over a field moves the person there, anywhere else (or Escape) leaves everything as it was.
// Each field's row carries data-drop-field="to|cc|bcc"; each bubble data-chip (GuestInput).

type Api = {
  begin: (e: React.PointerEvent<HTMLElement>, field: RecipientField, person: Person) => void;
  move: (email: string, from: RecipientField, to: RecipientField) => void;
  dragging: { field: RecipientField; email: string } | null;
};

const Ctx = createContext<Api | null>(null);
export const useRecipientDrag = () => useContext(Ctx);

const HOLD_MS = 350; // a finger holds this long before the bubble lifts
const SLOP_TOUCH = 8; // a finger that moves more than this first is scrolling
const SLOP_MOUSE = 4;

type Drag = {
  field: RecipientField;
  person: Person;
  touch: boolean;
  x: number;
  y: number;
  over: RecipientField | null;
  index: number;
  bar: { x: number; y: number; h: number } | null;
};

// Where in a field's row a drop at (x, y) goes: before the first bubble that is on a later line,
// or on this line to the right of the pointer's x; else the end. Also where to draw the bar.
function placeIn(row: HTMLElement, x: number, y: number): Pick<Drag, "index" | "bar"> {
  const chips = [...row.querySelectorAll<HTMLElement>("[data-chip]")];
  const rects = chips.map((c) => c.getBoundingClientRect());
  let index = chips.length;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (y < r.top || (y <= r.bottom && x < r.left + r.width / 2)) {
      index = i;
      break;
    }
  }
  if (index < rects.length) return { index, bar: { x: rects[index].left - 3, y: rects[index].top, h: rects[index].height } };
  const last = rects[rects.length - 1];
  if (last) return { index, bar: { x: last.right + 2, y: last.top, h: last.height } };
  const box = row.querySelector<HTMLElement>(".guest-box")?.getBoundingClientRect();
  return { index, bar: box ? { x: box.left, y: box.top + box.height / 2 - 11, h: 22 } : null };
}

export function RecipientDrag({
  children,
  onMove,
  onStart,
}: {
  children: React.ReactNode;
  onMove: (email: string, from: RecipientField, to: RecipientField, index?: number) => void;
  onStart?: (from: RecipientField) => void; // the composer shows Cc and Bcc
}) {
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const overRow = useRef<HTMLElement | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const latest = useRef({ onMove, onStart });
  latest.current = { onMove, onStart };

  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const outline = (row: HTMLElement | null) => {
    if (overRow.current === row) return;
    overRow.current?.classList.remove("drop-over");
    row?.classList.add("drop-over");
    overRow.current = row;
  };
  useEffect(() => () => stop.current?.(), []);

  const begin: Api["begin"] = (e, field, person) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return; // ctrl-click is the Mac's right click
    if ((e.target as HTMLElement).closest("button, input")) return;
    stop.current?.();
    const id = e.pointerId;
    const touch = e.pointerType !== "mouse";
    const x0 = e.clientX;
    const y0 = e.clientY;
    let active = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const update = (x: number, y: number) => {
      const d = dragRef.current;
      if (!d) return;
      const row = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-drop-field]") ?? null;
      outline(row);
      const over = (row?.dataset.dropField as RecipientField | undefined) ?? null;
      setDrag({ ...d, x, y, over, ...(row ? placeIn(row, x, y) : { index: 0, bar: null }) });
    };
    const start = (x: number, y: number) => {
      active = true;
      window.getSelection()?.removeAllRanges();
      document.documentElement.classList.add("recipient-dragging");
      if (touch) navigator.vibrate?.(8);
      latest.current.onStart?.(field);
      setDrag({ field, person, touch, x, y, over: null, index: 0, bar: null });
      // Cc and Bcc may have just appeared under the pointer; measure once they're laid out.
      requestAnimationFrame(() => update(x, y));
    };
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", end);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("contextmenu", onContextMenu, true);
      document.removeEventListener("keydown", onKey, true);
      document.documentElement.classList.remove("recipient-dragging");
      outline(null);
      if (dragRef.current) setDrag(null);
      stop.current = null;
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (!active) {
        const far = Math.hypot(ev.clientX - x0, ev.clientY - y0);
        if (touch) {
          if (far > SLOP_TOUCH) end(); // a scroll, not a hold
          return;
        }
        if (far < SLOP_MOUSE) return;
        start(ev.clientX, ev.clientY);
      }
      ev.preventDefault();
      update(ev.clientX, ev.clientY);
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const d = dragRef.current;
      if (active) {
        // The click that follows the drop must not open the bubble's card.
        const swallow = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 60);
      }
      end();
      if (active && d?.over) latest.current.onMove(d.person.email, d.field, d.over, d.index);
    };
    // Once the bubble is lifted, the finger drags it instead of scrolling the page.
    const onTouchMove = (ev: TouchEvent) => active && ev.cancelable && ev.preventDefault();
    const onContextMenu = (ev: Event) => (active || touch) && ev.preventDefault();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !active) return;
      ev.preventDefault();
      ev.stopPropagation(); // the composer stays open
      end();
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", end);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("keydown", onKey, true);
    if (touch) timer = setTimeout(() => start(x0, y0), HOLD_MS);
    stop.current = end;
  };

  const api: Api = {
    begin,
    move: (email, from, to) => onMove(email, from, to),
    dragging: drag ? { field: drag.field, email: drag.person.email } : null,
  };

  return (
    <Ctx.Provider value={api}>
      {children}
      {drag &&
        createPortal(
          <>
            {drag.over && drag.bar && <div className="recipient-drop-bar" style={{ left: drag.bar.x, top: drag.bar.y, height: drag.bar.h }} />}
            <div
              className={`recipient-ghost${drag.touch ? " touch" : ""}${drag.over ? "" : " away"}`}
              style={{ left: drag.x, top: drag.y }}
              aria-hidden
            >
              {drag.person.name || drag.person.email}
            </div>
          </>,
          document.body,
        )}
    </Ctx.Provider>
  );
}
