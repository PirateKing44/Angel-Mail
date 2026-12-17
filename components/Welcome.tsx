"use client";
import { useCallback, useEffect, useState } from "react";
import type { Onboarding, OnboardingStep } from "@/lib/edition.ts";
import { APP_NAME } from "@/lib/brand.ts";
import { Actions } from "./EditionPanels.tsx";
import { Card } from "./SettingsCard.tsx";

// /welcome: the edition's onboarding steps (lib/edition.ts). Keeps checking while a step is under
// way (the mailbox study, writing the profile) or while a just-completed Stripe Checkout settles,
// and stops once everything is ready.
export function Welcome() {
  const [d, setD] = useState<Onboarding | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/edition/welcome");
      if (r.status === 404) {
        location.replace("/");
        return;
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error || `${r.status}`);
      }
      const next = (await r.json()) as Onboarding;
      setD(next);
      setError("");
      if (next.ready) setConfirming(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    setIsDesktop(typeof window !== "undefined" && !!(window as unknown as { sterlingDesktop?: unknown }).sterlingDesktop);
    const params = new URLSearchParams(location.search);
    if (params.get("checkout") === "done") {
      setConfirming(true);
      history.replaceState(null, "", "/welcome");
    }
    void load();
  }, [load]);

  // Poll quickly while a Stripe Checkout webhook settles (up to ~30s), or every 10s while background
  // onboarding steps (mailbox study / profile) are running. Nothing refreshes while hidden (OPS.1).
  const doing = d?.steps.some((s) => s.state === "doing");
  useEffect(() => {
    if (confirming && d && !d.ready) {
      let tries = 0;
      const t = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        tries += 1;
        void load();
        if (tries >= 15) {
          clearInterval(t);
          setConfirming(false);
        }
      }, 2000);
      return () => clearInterval(t);
    }
    if (!doing) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10_000);
    return () => clearInterval(t);
  }, [confirming, d, doing, load]);

  // Refresh when returning from an external browser tab (e.g., Stripe Checkout opened from the Mac app).
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    location.href = "/";
  };

  const doneCount = d ? d.steps.filter((s) => s.state === "done").length : 0;
  const totalSteps = d ? d.steps.length : 0;
  const pct = totalSteps ? Math.round((doneCount / totalSteps) * 100) : 0;

  return (
    <main className={`welcome-page${isDesktop ? " desktop-app" : ""}`}>
      {isDesktop && <div className="welcome-dragbar" aria-hidden="true" />}
      <div className="welcome-card">
        <div className="welcome-head">
          <div className="welcome-brand">
            <span className="welcome-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="4" width="20" height="16" rx="3" />
                <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
              </svg>
            </span>
            <span className="welcome-eyebrow">{APP_NAME}</span>
          </div>
          <h1>{d?.title || `Welcome to ${APP_NAME}`}</h1>
          <p className="muted">{d?.note || "Getting your account ready…"}</p>
          {d && totalSteps > 0 && (
            <div className="welcome-progress">
              <div className="welcome-progress-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${pct}%` }} />
              </div>
              <span className="welcome-progress-label">
                {doneCount} of {totalSteps} ready
              </span>
            </div>
          )}
        </div>

        {confirming && d && !d.ready && (
          <div className="welcome-confirming" role="status">
            <span className="welcome-pulse" aria-hidden="true" />
            <div>
              <strong>Confirming your subscription…</strong>
              <span className="muted">This usually takes a couple of seconds.</span>
            </div>
            <button className="btn" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        )}

        {error && (
          <div className="welcome-error">
            <p className="danger">{error}</p>
            <button className="btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        {!d && !error && (
          <Card>
            <div className="welcome-skeleton">
              <div className="skel-line" style={{ width: "42%" }} />
              <div className="skel-line" style={{ width: "86%" }} />
              <div className="skel-line" style={{ width: "68%" }} />
            </div>
          </Card>
        )}

        {d && (
          <>
            <Card>
              <div className="welcome-steps">
                {d.steps.map((s, idx) => (
                  <StepRow key={s.id} step={s} index={idx + 1} onChanged={load} />
                ))}
              </div>
            </Card>

            {d.highlights && d.highlights.length > 0 && (
              <Card title={`Included with ${APP_NAME}`}>
                <ul className="welcome-highlights">
                  {d.highlights.map((h) => (
                    <li key={h}>
                      <span className="welcome-check" aria-hidden="true">✓</span>
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <div className="welcome-foot">
              <button className="link-btn muted" onClick={signOut}>
                Switch account
              </button>
              <div className="welcome-foot-cta">
                {d.ready === false ? (
                  <span className="muted welcome-wait-note">{d.done.label}</span>
                ) : (
                  <Actions actions={[{ ...d.done, primary: true }]} onChanged={load} />
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

function StepRow({ step: s, index, onChanged }: { step: OnboardingStep; index: number; onChanged: () => void }) {
  return (
    <div className={`welcome-step state-${s.state}`}>
      <div className={`welcome-step-badge state-${s.state}`} aria-hidden="true">
        {s.state === "done" ? "✓" : s.state === "doing" ? <span className="welcome-pulse" /> : index}
      </div>
      <div className="welcome-step-body">
        <div className="welcome-step-head">
          <strong className="welcome-step-title">{s.title}</strong>
          <span className={`settings-tag${s.state === "doing" ? " active" : ""}`}>{STEP_STATE[s.state]}</span>
        </div>
        <p className="welcome-step-note">{s.note}</p>
        {s.actions?.length ? (
          <div className="welcome-step-actions">
            <Actions actions={s.actions} onChanged={onChanged} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

const STEP_STATE: Record<OnboardingStep["state"], string> = {
  done: "Done",
  doing: "In progress",
  todo: "Action needed",
  waiting: "Next",
};
