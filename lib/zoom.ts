import "server-only";
import { HttpError } from "./auth.ts";
import { serverZoom } from "./zoomauth.ts";
import { ownerToken } from "./zoomconnect.ts";

// Zoom meetings on the person's own Zoom account when they connected it (Connect Zoom, UI.24,
// lib/zoomconnect.ts), else through the server-wide Server-to-Server OAuth app if this server has one
// (ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET), which makes every meeting as that account's user.

let cached: { token: string; expires: number } | null = null;

export function zoomConfigured(): boolean {
  return serverZoom(process.env);
}

// The token a meeting for this owner is made with: their own connection first, then the server-wide
// app; null when neither (the meeting panel then offers Connect Zoom).
export async function zoomTokenFor(owner: string): Promise<string | null> {
  return (await ownerToken(owner)) ?? (zoomConfigured() ? zoomToken() : null);
}

async function zoomToken(): Promise<string> {
  if (cached && cached.expires > Date.now()) return cached.token;
  if (!zoomConfigured()) throw new HttpError(503, "Zoom isn't set up on this server (ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET).");
  const basic = Buffer.from(`${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`).toString("base64");
  const r = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(process.env.ZOOM_ACCOUNT_ID!)}`, {
    method: "POST",
    headers: { authorization: `Basic ${basic}` },
  });
  const j = (await r.json()) as { access_token?: string; expires_in?: number; reason?: string; error?: string };
  if (!r.ok || !j.access_token) throw new HttpError(502, `Zoom sign-in failed: ${j.reason || j.error || r.status}`);
  cached = { token: j.access_token, expires: Date.now() + ((j.expires_in || 3600) - 60) * 1000 };
  return cached.token;
}

export async function zoomStatus(): Promise<{ configured: boolean; ok: boolean; error?: string }> {
  if (!zoomConfigured()) return { configured: false, ok: false };
  try {
    await zoomToken();
    return { configured: true, ok: true };
  } catch (e) {
    return { configured: true, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type ZoomDialIn = { number: string; country: string; city: string };
export type ZoomMeeting = {
  id: number;
  topic: string;
  joinUrl: string;
  password: string;
  phonePassword: string; // Zoom's numeric passcode for dialling in
  startTime: string;
  timezone: string;
  dialIns: ZoomDialIn[];
};

// `start` is local wall time "YYYY-MM-DDTHH:MM:SS" in `timezone`.
// The server-wide app's token, for its own check (/api/zoom/status).
export const serverZoomToken = () => zoomToken();

export async function createZoomMeeting(token: string, m: { topic: string; start: string; durationMin: number; timezone: string; agenda?: string }): Promise<ZoomMeeting> {
  const r = await fetch("https://api.zoom.us/v2/users/me/meetings", {
    method: "POST",
    redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      type: 2,
      topic: m.topic.slice(0, 200),
      start_time: m.start,
      duration: m.durationMin,
      timezone: m.timezone,
      agenda: (m.agenda || "").slice(0, 2000),
      settings: { join_before_host: false, waiting_room: true },
    }),
  });
  const j = (await r.json()) as {
    id?: number;
    join_url?: string;
    password?: string;
    pstn_password?: string;
    start_time?: string;
    timezone?: string;
    message?: string;
    settings?: { global_dial_in_numbers?: { number?: string; country?: string; city?: string; type?: string }[] };
  };
  if (!r.ok || !j.join_url) throw new HttpError(502, `Zoom couldn't create the meeting: ${j.message || r.status}`);
  const dialIns = (j.settings?.global_dial_in_numbers || [])
    .filter((d) => d.number && d.type !== "tollfree" && d.type !== "premium")
    .map((d) => ({ number: d.number!.trim(), country: d.country || "", city: d.city || "" }));
  return {
    id: j.id!,
    topic: m.topic,
    joinUrl: j.join_url,
    password: j.password || "",
    phonePassword: j.pstn_password || "",
    startTime: m.start,
    timezone: m.timezone,
    dialIns,
  };
}

export async function deleteZoomMeeting(token: string, id: number): Promise<boolean> {
  const r = await fetch(`https://api.zoom.us/v2/meetings/${id}`, { method: "DELETE", redirect: "error", headers: { authorization: `Bearer ${token}` } }).catch(() => null);
  return !!r?.ok;
}

const spacedId = (id: number) => String(id).replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1 $2 $3");
const digits = (n: string) => n.replace(/[^\d+]/g, "");

// The same invitation text Zoom's "Copy invitation" produces: link, ID, passcode, one-tap mobile
// and dial-in numbers. Goes in the calendar event's description.
export function zoomInvitation(m: ZoomMeeting, host: string): string {
  const when = new Date(`${m.startTime}Z`).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const tap = m.dialIns.slice(0, 2).map((d) => `${digits(d.number)},,${m.id}#${m.phonePassword ? `,,,,*${m.phonePassword}#` : ""} ${d.country}${d.city ? ` (${d.city})` : ""}`);
  const dial = m.dialIns.slice(0, 8).map((d) => `• ${d.number} ${d.country}${d.city ? ` (${d.city})` : ""}`);
  const idLines = [`Meeting ID: ${spacedId(m.id)}`, m.password ? `Passcode: ${m.password}` : ""].filter(Boolean);
  return [
    `${host} is inviting you to a scheduled Zoom meeting.`,
    "",
    `Topic: ${m.topic}`,
    `Time: ${when} ${m.timezone.replace(/_/g, " ")}`,
    "",
    "Join Zoom Meeting",
    m.joinUrl,
    "",
    ...idLines,
    ...(tap.length ? ["", "---", "", "One tap mobile", ...tap] : []),
    ...(dial.length ? ["", "---", "", "Dial by your location", ...dial, "", `Meeting ID: ${spacedId(m.id)}`, ...(m.phonePassword ? [`Passcode: ${m.phonePassword}`] : [])] : []),
  ].join("\n");
}

// Google Calendar's conferencing block for the event, so Calendar shows "Join Zoom Meeting" with the
// ID and passcode (and dial-in numbers) instead of only a link in the location.
// Google only accepts conferencing icons it hosts; this is the logo of Zoom's own Google Workspace add-on.
const ZOOM_ICON = "https://lh3.googleusercontent.com/l8psb4_heKG3aNR4uPZ43AbOcVEwNtbJXc3y4vihUq_Z60QxNLU";

export function zoomConferenceData(m: ZoomMeeting) {
  const host = new URL(m.joinUrl).host;
  return {
    conferenceId: String(m.id),
    conferenceSolution: { key: { type: "addOn" }, name: "Zoom Meeting", iconUri: ZOOM_ICON },
    // Google rejects the whole event if a phone link carries Zoom's ",,,,*passcode#" suffix, so
    // the dial-in passcode goes in its own field.
    entryPoints: [
      { entryPointType: "video", uri: m.joinUrl, label: `${host}/j/${m.id}`, meetingCode: String(m.id), ...(m.password ? { passcode: m.password } : {}) },
      ...m.dialIns.slice(0, 1).map((d) => ({
        entryPointType: "phone",
        uri: `tel:${digits(d.number)},,${m.id}#`,
        label: d.number,
        ...(m.phonePassword ? { passcode: m.phonePassword } : {}),
      })),
    ],
    notes: `Meeting ID: ${spacedId(m.id)}${m.password ? `<br>Passcode: ${m.password}` : ""}`,
  };
}
