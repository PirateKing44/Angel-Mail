"use client";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand.ts";
import { resetNote } from "@/lib/publicdemo.ts";

// The public demo's banner (lib/publicdemo.ts, /api/me `publicDemo`): it says this is the demo with
// made-up mail that starts over on a schedule, and links to the source and to sign-up. Hidden for the
// rest of the visit once closed.
export type PublicDemoInfo = { resetMinutes: number; nextResetAt: number; repoUrl: string; signUpUrl: string | null };

export function DemoBanner({ info }: { info: PublicDemoInfo }) {
  const [shut, setShut] = useState(() => {
    try {
      return sessionStorage.getItem("sm_demo_banner") === "shut";
    } catch {
      return false;
    }
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (shut) return null;
  const close = () => {
    setShut(true);
    try {
      sessionStorage.setItem("sm_demo_banner", "shut");
    } catch {}
  };
  return (
    <div className="demo-banner" role="status">
      <strong>You&rsquo;re in the demo.</strong>
      <span className="demo-banner-note">
        Made-up mail, nothing is really sent, and other visitors may see what you try. {resetNote(now, info.resetMinutes)}.
      </span>
      <a href={info.repoUrl} target="_blank" rel="noreferrer">
        {APP_NAME} on GitHub
      </a>
      {info.signUpUrl && (
        <a className="demo-banner-cta" href={info.signUpUrl}>
          Sign up
        </a>
      )}
      <button className="demo-banner-close" onClick={close} aria-label="Hide this banner" title="Hide">
        ×
      </button>
    </div>
  );
}
