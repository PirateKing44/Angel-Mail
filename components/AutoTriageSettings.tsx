"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { estimate, usd, type ModelInfo, type RunResult, type TriageSettings } from "@/lib/autotriage.ts";
import { api } from "./api.ts";
import { listDate } from "./format.ts";

type Data = { inboxes: TriageSettings[]; models: ModelInfo[]; frequencies: { hours: number; label: string; perDay: number }[]; month: { runs: number; costUsd: number }; missing: Record<string, string>; waiting?: Record<string, string> };

// Agent proposals → Auto triage…: per inbox on/off, how often, which model, the last run and Run now.
// Each run writes one batch to Agent proposals; nothing happens to the mail until the owner approves.
export function AutoTriageSettings({ onClose, onRan }: { onClose: () => void; onRan: (r: RunResult) => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<string | null>(null);
  useEffect(() => {
    api<Data>("/api/autotriage")
      .then(setD)
      .catch((e) => setError((e as Error).message));
  }, []);
  const save = async (account: string, patch: Partial<Pick<TriageSettings, "enabled" | "everyHours" | "model">>) => {
    if (!d) return;
    setD({ ...d, inboxes: d.inboxes.map((s) => (s.account === account ? { ...s, ...patch } : s)) });
    try {
      const r = await api<Pick<Data, "inboxes" | "waiting">>("/api/autotriage", { method: "POST", json: { account, ...patch } });
      setD((x) => (x ? { ...x, inboxes: r.inboxes, waiting: r.waiting } : x));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const runNow = async (account: string) => {
    setRunning(account);
    setError("");
    try {
      const r = await api<{ result: RunResult }>("/api/autotriage/run", { method: "POST", json: { account } });
      setD((x) => (x ? { ...x, inboxes: x.inboxes.map((s) => (s.account === account ? { ...s, lastRunAt: r.result.at, lastResult: r.result } : s)) } : x));
      onRan(r.result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(null);
    }
  };

  const on = d?.inboxes.filter((s) => s.enabled) || [];
  const monthly = on.reduce((sum, s) => sum + estimate(s.model, d!.frequencies.find((f) => f.hours === s.everyHours)?.perDay || 1, 1, d!.models).perMonth, 0);
  const blocked = [...new Set(on.map((s) => d?.missing[s.model]).filter(Boolean))];

  return createPortal(
    <div
      className="overlay sig-overlay"
      onMouseDown={onClose}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="sig-editor triage-settings" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sig-editor-head">
          <h2>Auto triage</h2>
          <span className="muted">a scheduled pass over each inbox</span>
        </div>
        <p className="muted triage-how">
          Reads new Inbox mail and suggests Done, Unsubscribe, Reply, Remind me, Star or Label, each with a reason. Suggestions wait in Agent proposals; nothing happens until you approve, and replies are only drafts.
        </p>
        {!d ? (
          <p className="muted">{error || "Loading…"}</p>
        ) : (
          <>
            {d.inboxes.map((s) => {
              const model = d.models.find((m) => m.id === s.model) || d.models[0];
              const freq = d.frequencies.find((f) => f.hours === s.everyHours) || d.frequencies[0];
              const est = estimate(s.model, freq.perDay, 1, d.models);
              return (
                <div key={s.account} className={`triage-inbox${s.enabled ? "" : " off"}`}>
                  <div className="triage-row">
                    <input type="checkbox" className="switch" checked={s.enabled} onChange={() => save(s.account, { enabled: !s.enabled })} aria-label={`Auto triage for ${s.account}`} />
                    <strong className="triage-account">{s.account}</strong>
                    <span className="spacer" />
                    <button className="btn" disabled={running !== null || s.model === "agent"} onClick={() => runNow(s.account)} title={s.model === "agent" ? "The agent runs this inbox's pass itself" : "Run a pass now"}>
                      {running === s.account ? "Running…" : "Run now"}
                    </button>
                  </div>
                  <div className="triage-row triage-opts">
                    <select value={s.everyHours} onChange={(e) => save(s.account, { everyHours: Number(e.target.value) })} aria-label="How often">
                      {d.frequencies.map((f) => (
                        <option key={f.hours} value={f.hours}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                    <select value={s.model} onChange={(e) => save(s.account, { model: e.target.value as TriageSettings["model"] })} aria-label="Which model">
                      {d.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="muted triage-meta">
                    {model.note}
                    {model.ai ? (model.priced === false ? " · price not known" : ` · up to ${usd(est.perRun)} a run, about ${usd(est.perMonth)} a month for this inbox`) : ""}
                  </div>
                  {d.waiting?.[s.account] && <p className="triage-warn">{d.waiting[s.account]}</p>}
                  {s.lastResult && <LastRun r={s.lastResult} />}
                </div>
              );
            })}
            <div className="triage-total">
              <span>
                {on.length ? `${on.length} ${on.length === 1 ? "inbox" : "inboxes"} on · ` : "All off · "}at most about {usd(monthly)} a month
              </span>
              <span className="muted">
                This month: {d.month.runs} {d.month.runs === 1 ? "run" : "runs"}, {usd(d.month.costUsd)}
              </span>
            </div>
            {blocked.map((why) => (
              <p key={why} className="triage-warn">
                {why}. Until then, runs with it stop with this message.
              </p>
            ))}
            {error && <p className="triage-warn">{error}</p>}
          </>
        )}
        <div className="sig-editor-foot">
          <span className="muted">Runs about 7 am, 1 pm and 7 pm. Batches you don't decide expire after 7 days.</span>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function LastRun({ r }: { r: RunResult }) {
  const what = r.error
    ? `stopped: ${r.error}`
    : !r.candidates
      ? "no new mail"
      : r.jobId && !r.proposalId
        ? `${r.candidates} new, ${r.working ? "the agent is on it" : "with the worker"}`
        : `${r.candidates} new, ${r.items} ${r.items === 1 ? "suggestion" : "suggestions"}`;
  return (
    <div className={`triage-last${r.error ? " err" : ""}`}>
      Last run {listDate(r.at)} · {r.model} · {what}
      {r.costUsd ? ` · ${usd(r.costUsd)}` : ""}
    </div>
  );
}
