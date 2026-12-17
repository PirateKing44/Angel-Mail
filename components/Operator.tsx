"use client";
import { useCallback, useEffect, useState } from "react";
import type { SettingsSection } from "@/lib/edition.ts";
import { EditionCards } from "./EditionPanels.tsx";

// /operator (app/operator): the operator's sections as data from /api/edition/operator. Until the last
// Google sign-in is under an hour old the page only shows things; the server refuses the changes too.

type Data = { sections: SettingsSection[]; fresh: boolean; signIn: string };

export function Operator() {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/edition/operator");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      setData(j as Data);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const section = data?.sections.find((s) => s.id === tab) || data?.sections[0];

  return (
    <div className="setup">
      <div className="setup-inner" style={{ maxWidth: 820 }}>
        <header className="setup-head">
          <div>
            <h1>Operator</h1>
            <p className="muted">Only you can open this page.</p>
          </div>
        </header>
        {error && <p className="setup-note bad">{error}</p>}
        {data && !data.fresh && (
          <p className="setup-note operator-stale">
            <span>To make changes, sign in with Google again. It lasts an hour.</span>
            <a className="btn primary" href={data.signIn}>
              Sign in again
            </a>
          </p>
        )}
        {data && (
          <nav className="operator-tabs" aria-label="Operator sections">
            {data.sections.map((s) => (
              <button key={s.id} className={s === section ? "btn primary" : "btn"} aria-current={s === section ? "page" : undefined} onClick={() => setTab(s.id)}>
                {s.label}
              </button>
            ))}
          </nav>
        )}
        {section && <EditionCards key={section.id} cards={section.cards} onChanged={load} />}
      </div>
    </div>
  );
}
