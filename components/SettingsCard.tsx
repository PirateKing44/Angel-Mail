import type { ReactNode } from "react";

// The pieces every Settings page is made of (components/SettingsModal.tsx): a titled card, and rows
// with what it is on the left and the control on the right.
export function Card({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="settings-section">
      {(title || aside) && (
        <div className="settings-section-head">
          {title && <h3>{title}</h3>}
          {aside}
        </div>
      )}
      <div className="settings-card">{children}</div>
    </div>
  );
}

export function Row({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">{title}</div>
        {note && <div className="settings-row-note">{note}</div>}
      </div>
      {children && <div className="settings-row-control">{children}</div>}
    </div>
  );
}
