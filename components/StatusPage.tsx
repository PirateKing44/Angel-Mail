"use client";
import { useEffect, useState } from "react";
import { statusLines } from "@/lib/health.ts";

// /status (app/status/page.tsx): fetches /api/health now and every minute, and shows each part.
const WORDS = { ok: "Working", warn: "Needs a look", down: "Down" } as const;

export function StatusPage({ app, history }: { app: string; history: string | null }) {
  const [body, setBody] = useState<Record<string, unknown> | null | undefined>(undefined);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const look = async () => {
      try {
        const r = await fetch("/api/health", { cache: "no-store" });
        // 503 still carries the body: what is down.
        const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
        // Rate limited: keep what was shown.
        if (live) setBody((prev) => (r.status === 429 ? (prev ?? null) : j));
      } catch {
        if (live) setBody(null);
      }
      if (live) setAt(Date.now());
    };
    void look();
    const t = setInterval(look, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  const view = body === undefined ? null : statusLines(body);
  return (
    <main className="status">
      <div className="status-inner">
        <h1>{app} status</h1>
        {!view ? (
          <p className="muted">Checking…</p>
        ) : (
          <>
            <p className={`status-overall ${view.overall}`}>{view.overall === "ok" ? "Everything is working" : view.overall === "warn" ? "Working, with something to look at" : "Something is down"}</p>
            <ul className="status-lines">
              {view.lines.map((l) => (
                <li key={l.part}>
                  <span className={`status-dot ${l.state}`} aria-hidden />
                  <span className="status-part">{l.part}</span>
                  <span className="status-note">{l.note}</span>
                  <span className={`status-state ${l.state}`}>{WORDS[l.state]}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="muted status-foot">
          {at ? `Checked ${new Date(at).toLocaleTimeString()} · refreshes every minute` : ""}
          {history && (
            <>
              {at ? " · " : ""}
              <a href={history} rel="noopener noreferrer">
                Incident history
              </a>
            </>
          )}
        </p>
      </div>
    </main>
  );
}
