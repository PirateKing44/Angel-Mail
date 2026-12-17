"use client";
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./icons.tsx";

export type FootItem = { id: string; label: string; icon: IconName; keys?: string[]; hint?: string; active?: boolean; onPick: () => void };

// The bottom of the folder panel, pinned outside its scroll: what's waiting for you, then one account
// row that slides the settings menu up from itself. Open or closed is remembered; Esc or a click elsewhere folds it away.
export function SidebarFoot({
  label,
  avatar,
  waiting,
  onWaiting,
  items,
  onSignOut,
}: {
  label: string;
  avatar: string;
  waiting: string;
  onWaiting: () => void;
  items: FootItem[];
  onSignOut?: () => void;
}) {
  const [open, setOpenState] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    try {
      setOpenState(localStorage.getItem("sm_account_menu") === "1");
    } catch {}
  }, []);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    try {
      localStorage.setItem("sm_account_menu", v ? "1" : "0");
    } catch {}
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    // Capture, so Esc folds the menu before it reaches the app's own Esc (back to the list).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".overlay, .sheet")) return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };

  return (
    <div className={open ? "sidebar-foot open" : "sidebar-foot"} ref={box}>
      {waiting && (
        <button className="nav waiting" onClick={onWaiting}>
          <span>{waiting}</span>
        </button>
      )}
      <div className="foot-menu" id="sm-account-menu" aria-hidden={!open} inert={!open}>
        <div className="foot-menu-inner">
          {items.map((it) => (
            <button key={it.id} className={it.active ? "foot-item active" : "foot-item"} onClick={pick(it.onPick)}>
              <Icon name={it.icon} />
              <span className="foot-label">{it.label}</span>
              {it.hint && <span className="foot-hint">{it.hint}</span>}
              {it.keys && (
                <span className="keys">
                  {it.keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </span>
              )}
            </button>
          ))}
          {onSignOut && (
            <>
              <div className="foot-sep" />
              <button className="foot-item" onClick={pick(onSignOut)}>
                <Icon name="signout" />
                <span className="foot-label">Sign out</span>
              </button>
            </>
          )}
        </div>
      </div>
      <button className="foot-account" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="sm-account-menu" title={open ? "Hide settings" : "Settings and account"}>
        <span className="acct-dot" aria-hidden>
          {avatar}
        </span>
        <span className="foot-email">{label}</span>
        <span className="foot-chevron" aria-hidden>
          <Icon name="up" size={14} />
        </span>
      </button>
    </div>
  );
}
