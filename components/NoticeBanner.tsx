"use client";
import { useState } from "react";
import type { Notice, NoticeAction } from "@/lib/edition.ts";
import { api } from "./api.ts";

// The one notice over the app (lib/edition.ts notice, /api/me `notice`): a line and at most two buttons.
// Closing it, or the button that only acknowledges it, keeps it closed (POST /api/notice).
export function NoticeBanner({ notice }: { notice: Notice }) {
  const [shut, setShut] = useState(false);
  if (shut) return null;
  const close = () => {
    setShut(true);
    api("/api/notice", { method: "POST", json: { id: notice.id }, busy: false }).catch(() => undefined);
  };
  const press = (a: NoticeAction) => (a.post ? api(a.post, { method: "POST", json: a.body || {} }).then(close, () => undefined) : close());
  return (
    <div className="demo-banner notice-banner" role="status">
      <span className="demo-banner-note">{notice.text}</span>
      {notice.actions.map((a, i) => {
        const cls = i === 0 ? "btn primary" : "btn";
        return a.href ? (
          <a key={a.label} className={cls} href={a.href} {...(a.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>
            {a.label}
          </a>
        ) : (
          <button key={a.label} className={cls} onClick={() => press(a)}>
            {a.label}
          </button>
        );
      })}
      <button className="demo-banner-close" onClick={close} aria-label="Not now" title="Not now">
        ×
      </button>
    </div>
  );
}
