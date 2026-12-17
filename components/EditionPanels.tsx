"use client";
import { useEffect, useRef, useState } from "react";
import type { PanelAction, PanelCard, PanelStat } from "@/lib/edition.ts";
import { api } from "./api.ts";
import { Card, Row } from "./SettingsCard.tsx";

// Draws an edition's panels (lib/edition.ts): cards of rows with optional impact stat tiles,
// usage meters and buttons, sent by the server as data. The core knows nothing about what they
// say; a self-hosted copy has none. Used by Settings and /welcome (components/Welcome.tsx).

type DesktopBridge = { openExternal?: (url: string) => Promise<boolean> };
const desktopBridge = (): DesktopBridge | undefined =>
  typeof window !== "undefined" ? (window as unknown as { sterlingDesktop?: DesktopBridge }).sterlingDesktop : undefined;

export function EditionCards({ cards, onChanged }: { cards: PanelCard[]; onChanged: () => void }) {
  return (
    <>
      {cards.map((c, i) => (
        <Card key={`${c.title || ""}${i}`} title={c.title}>
          {c.stats?.length ? <StatStrip stats={c.stats} /> : null}
          {c.note && <Row title="" note={c.note} />}
          {c.rows.map((r, j) => (
            <Row
              key={`${r.title}${j}`}
              title={
                <>
                  {r.title}
                  {r.tag && <span className="settings-tag"> {r.tag}</span>}
                </>
              }
              note={
                (r.note || r.meter) && (
                  <>
                    {r.note}
                    {r.meter && <Meter used={r.meter.used} of={r.meter.of} label={r.meter.label} tone={r.meter.tone} />}
                  </>
                )
              }
            >
              {r.actions?.length ? <Actions actions={r.actions} onChanged={onChanged} /> : null}
            </Row>
          ))}
        </Card>
      ))}
    </>
  );
}

export function StatStrip({ stats }: { stats: PanelStat[] }) {
  return (
    <div className="stat-strip">
      {stats.map((s) => (
        <div key={s.label} className="stat-tile">
          <div className="stat-value">{s.value}</div>
          <div className="stat-label">{s.label}</div>
          {s.note && <div className="stat-note">{s.note}</div>}
        </div>
      ))}
    </div>
  );
}

function Meter({ used, of, label, tone }: { used: number; of: number | null; label?: string; tone?: "ok" | "warn" | "full" }) {
  if (of === null) return null;
  const share = of > 0 ? Math.min(1, used / of) : 1;
  const level = tone || (share >= 0.95 ? "full" : share >= 0.75 ? "warn" : "ok");
  return (
    <span className={`ed-meter ${level}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={of} aria-valuenow={used} style={{ display: "block" }}>
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </span>
  );
}

export function Actions({ actions, onChanged }: { actions: PanelAction[]; onChanged: () => void }) {
  return (
    <div className="ed-actions">
      {actions.map((a, i) => (
        <ActionControl key={`${a.label}${i}`} a={a} onChanged={onChanged} />
      ))}
    </div>
  );
}

function ActionControl({ a, onChanged }: { a: PanelAction; onChanged: () => void }) {
  const [value, setValue] = useState(a.field?.value || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const focusCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => focusCleanup.current?.(), []);
  useEffect(() => {
    setValue(a.field?.value || "");
  }, [a.field?.value]);
  const cls = `btn${a.primary ? " primary" : ""}${a.danger ? " danger" : ""}`;
  const go = async () => {
    setError("");
    setNotice("");
    if (a.copy !== undefined) {
      await navigator.clipboard?.writeText(a.copy).catch(() => undefined);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      return;
    }
    if (a.href) {
      const url = new URL(a.href, location.origin);
      if (a.field && value.trim()) url.searchParams.set(a.field.name, value.trim());
      // Only pages of this server.
      if (url.origin === location.origin) location.href = url.pathname + url.search;
      return;
    }
    if (!a.post) return;
    setBusy(true);
    try {
      const r = await api<{ url?: string }>(a.post, { method: "POST", json: { ...(a.body || {}), ...(a.field ? { [a.field.name]: value.trim() } : {}) } });
      if (r.url) {
        const target = new URL(r.url, location.origin);
        const bridge = desktopBridge();
        if (bridge?.openExternal && target.origin !== location.origin) {
          // In the Mac app, external billing pages (Stripe Checkout / Portal) open in the system
          // browser; clear busy and refresh automatically when the user returns to the app.
          await bridge.openExternal(target.href);
          setBusy(false);
          setNotice("Opened in your browser — return here once you're done.");
          focusCleanup.current?.();
          const onFocus = () => {
            focusCleanup.current?.();
            focusCleanup.current = null;
            setNotice("");
            onChanged();
          };
          focusCleanup.current = () => window.removeEventListener("focus", onFocus);
          window.addEventListener("focus", onFocus);
          return;
        }
        location.href = r.url;
      } else {
        setBusy(false);
        onChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <>
      {a.field && <input className={a.field.wide ? "wide" : undefined} value={value} onChange={(e) => setValue(e.target.value)} placeholder={a.field.placeholder} onKeyDown={(e) => e.key === "Enter" && go()} spellCheck={false} />}
      <button className={cls} onClick={go} disabled={busy}>
        {copied ? "Copied" : busy ? "…" : a.label}
      </button>
      {notice && <span className="ed-notice">{notice}</span>}
      {error && <span className="ed-error">{error}</span>}
    </>
  );
}
