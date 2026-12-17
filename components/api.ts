"use client";

import { showsBusy } from "@/lib/busy.ts";
import { parseThreadData, type ThreadData } from "@/lib/thread-data.ts";
import { busyFinish, busyStart } from "./Busy.tsx";

// The inbox every mail request is for; the server checks it belongs to the signed-in owner.
let account = "";
export function setAccount(email: string) {
  account = email;
}

// `busy`: show the busy envelope while this runs (components/Busy.tsx). Changes show it by default;
// a read asks for it when the owner is waiting on it, and background work turns it off.
export async function api<T>(path: string, init?: RequestInit & { json?: unknown; busy?: boolean }): Promise<T> {
  const { json, busy, ...rest } = init || {};
  const shows = showsBusy(rest.method, busy);
  if (shows) busyStart();
  let ok = false;
  try {
    const r = await fetch(path, {
      ...rest,
      headers: { "content-type": "application/json", ...(account ? { "x-sm-account": account } : {}), ...(rest.headers || {}) },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    // 402: the account can't use the app right now (lib/edition.ts access); /welcome says why.
    if (r.status === 402 && typeof location !== "undefined" && location.pathname !== "/welcome") location.assign("/welcome");
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    ok = true;
    return j;
  } finally {
    if (shows) busyFinish(ok);
  }
}

export async function getThreadData(id: string, busy: boolean): Promise<ThreadData> {
  return parseThreadData(await api<unknown>(`/api/threads/${encodeURIComponent(id)}`, { busy }));
}
