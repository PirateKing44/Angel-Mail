"use client";
import { api } from "./api.ts";

// Re-approve an inbox in Google with calendar permission added (Schedule and invitation RSVPs).
// The primary inbox signs in again; a linked inbox goes through the add-account flow.
export async function allowCalendarAccess(me: string, isPrimary: boolean, desktopApp: boolean) {
  const hint = `&hint=${encodeURIComponent(me)}`;
  if (isPrimary) location.href = `/api/auth/google?${desktopApp ? "app=1" : ""}${hint}`;
  else {
    const t = desktopApp ? (await api<{ ticket: string }>("/api/auth/link-ticket", { method: "POST" })).ticket : "";
    location.href = `/api/auth/google?link=1${desktopApp ? `&app=1&ticket=${encodeURIComponent(t)}` : ""}${hint}`;
  }
}
