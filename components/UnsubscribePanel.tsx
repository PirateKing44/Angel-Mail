"use client";
import { useCallback, useEffect, useState } from "react";
import type { Unsubscribe } from "@/lib/types.ts";
import { api } from "./api.ts";
import { listDate, name } from "./format.ts";

const LABEL: Record<Unsubscribe["status"], string> = {
  working: "Working…",
  done: "Unsubscribed",
  agent: "Needs a click",
  failed: "Failed",
  none: "No unsubscribe option",
  cancelled: "Undone",
};

const HOW: Record<Unsubscribe["method"], string> = {
  "": "",
  one_click: "one-click",
  email: "by email",
  link: "sender's page",
  auto: "clicked automatically",
  agent: "clicked by agent",
  manual: "by hand",
};

// The Unsubscribed folder's status list: what ⌘D did for each sender. Pages that need a button
// pressed are clicked automatically (lib/unsubclick.ts); one that can't be says why, and can still be
// opened and marked done by hand.
export function UnsubscribePanel({ onToast }: { onToast: (msg: string) => void }) {
  const [rows, setRows] = useState<Unsubscribe[] | null>(null);
  const [open, setOpen] = useState(true);

  const load = useCallback(() => {
    api<{ unsubscribes: Unsubscribe[] }>("/api/unsubscribe")
      .then((r) => setRows(r.unsubscribes))
      .catch((e: Error) => onToast(e.message));
  }, [onToast]);

  useEffect(load, [load]);
  // Keep checking while anything is still in progress, including a page being clicked right now.
  useEffect(() => {
    if (!rows?.some((r) => r.status === "working" || (r.status === "agent" && Date.now() - r.updatedAt < 120_000))) return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [rows, load]);

  const act = async (id: string, json: Record<string, unknown>, msg: string) => {
    try {
      await api("/api/unsubscribe", { method: "POST", json: { id, ...json } });
      onToast(msg);
      load();
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  if (!rows?.length) return null;
  const waiting = rows.filter((r) => r.status === "agent").length;
  const done = rows.filter((r) => r.status === "done").length;

  return (
    <section className="unsub-panel">
      <button className="unsub-head" onClick={() => setOpen((v) => !v)}>
        <strong>Unsubscribes</strong>
        <span className="muted small">
          {done} done{waiting ? ` · ${waiting} waiting for a click` : ""}
        </span>
        <span className="spacer" />
        <span className="muted small">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <ul className="unsub-rows">
          {rows.slice(0, 30).map((u) => (
            <li key={u.id}>
              <span className={`unsub-status s-${u.status}`}>{LABEL[u.status]}</span>
              <span className="unsub-who" title={u.sender.email}>
                {u.sender.email ? name(u.sender) : "…"}
                {u.subject && <span className="muted"> · {u.subject}</span>}
              </span>
              <span className="unsub-detail muted small" title={u.detail}>
                {u.status === "done" ? HOW[u.method] : u.detail}
              </span>
              <span className="unsub-actions">
                {(u.status === "agent" || u.status === "failed") && u.url && (
                  <>
                    <a className="btn ghost small" href={u.url} target="_blank" rel="noreferrer">
                      Open page
                    </a>
                    <button className="btn ghost small" onClick={() => act(u.id, { done: true, note: "Unsubscribed by hand on the sender's page." }, "Marked unsubscribed")}>
                      I did it
                    </button>
                  </>
                )}
                {(u.status === "failed" || u.status === "agent") && (
                  <button className="btn ghost small" onClick={() => act(u.id, { retry: true }, "Trying again")}>
                    Retry
                  </button>
                )}
              </span>
              <span className="unsub-date muted small">{listDate(u.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
