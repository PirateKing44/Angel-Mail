"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import type { ZoomStatus } from "@/lib/zoomauth.ts";

// Connect Zoom (UI.24), shared by the meeting panel and Settings → Calendar & video. Nothing polls:
// the status is read once, again when Zoom's page says it's done (a message from the popup), and
// when the window comes back to the front (the Mac app, whose Zoom sign-in is in the system browser).

const inDesktopApp = () => typeof window !== "undefined" && "sterlingDesktop" in window;

export function useZoom() {
  const [status, setStatus] = useState<ZoomStatus | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(() => {
    api<ZoomStatus>("/api/zoom")
      .then((s) => (setStatus(s), setError("")))
      .catch(() => setStatus((s) => s ?? { usable: false, canConnect: false, connected: null, server: false }));
  }, []);

  useEffect(() => {
    refresh();
    const onMessage = (e: MessageEvent) => {
      if (e.origin === location.origin && (e.data as { type?: string })?.type === "angel-zoom") refresh();
    };
    const onFocus = () => refresh();
    window.addEventListener("message", onMessage);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const connect = useCallback(async () => {
    setError("");
    if (inDesktopApp()) {
      // The Mac app opens Zoom in the system browser (desktop/main.mjs sends outside pages there).
      try {
        const r = await api<{ url?: string; demo?: boolean }>("/api/zoom/connect", { method: "POST" });
        if (r.url) location.href = r.url;
        else refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Couldn't start Connect Zoom.");
      }
      return;
    }
    const w = window.open("/api/zoom/connect", "angel-zoom", "popup,width=560,height=760");
    if (!w) location.href = "/api/zoom/connect"; // popups blocked: go there, it comes back to Settings
  }, [refresh]);

  const disconnect = useCallback(async () => {
    try {
      await api("/api/zoom", { method: "DELETE" });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't disconnect Zoom.");
    }
  }, [refresh]);

  return { status, error, refresh, connect, disconnect };
}
