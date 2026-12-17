import { apiError, isDemo, requireEmail } from "@/lib/auth.ts";
import { createZoomMeeting, deleteZoomMeeting, serverZoomToken, zoomStatus } from "@/lib/zoom.ts";
import { APP_NAME } from "@/lib/brand.ts";

// Whether the server-wide Zoom app's keys work (signs in to Zoom; creates nothing). With ?test=meeting it goes
// further: makes a real meeting a week out, deletes it at once, and reports what Zoom returned.
export async function GET(req: Request) {
  try {
    if (!isDemo()) await requireEmail();
    const status = await zoomStatus();
    if (new URL(req.url).searchParams.get("test") !== "meeting" || !status.ok) return Response.json(status);
    const start = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 11) + "10:00:00";
    const token = await serverZoomToken();
    const m = await createZoomMeeting(token, { topic: `${APP_NAME} check (deleted right away)`, start, durationMin: 30, timezone: "America/New_York" });
    const deleted = await deleteZoomMeeting(token, m.id);
    return Response.json({ ...status, meeting: { created: true, deleted, joinHost: new URL(m.joinUrl).host, hasPasscode: !!m.password } });
  } catch (e) {
    return apiError(e);
  }
}
