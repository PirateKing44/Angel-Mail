import { apiError, isDemo } from "@/lib/auth.ts";
import { activeAccount } from "@/lib/accounts.ts";
import { CalendarAccessNeeded, inviteStatus, respondToInvite } from "@/lib/gcal.ts";

// RSVP for an invitation shown in a thread, on the current inbox's Google Calendar.
// GET ?uid= reads the current answer; POST { uid, response } changes it and notifies the organizer.

const demoAnswers = new Map<string, string>();

function fail(e: unknown, account: string) {
  if (e instanceof CalendarAccessNeeded) return Response.json({ error: e.message, needsCalendarAccess: true, account }, { status: 403 });
  return apiError(e);
}

export async function GET(req: Request) {
  let account = "";
  try {
    account = isDemo() ? "" : await activeAccount();
    const uid = new URL(req.url).searchParams.get("uid") || "";
    if (!uid) return Response.json({ error: "uid required" }, { status: 400 });
    if (isDemo()) return Response.json({ found: true, status: demoAnswers.get(uid) || "needsAction", link: "" });
    return Response.json(await inviteStatus(account, uid));
  } catch (e) {
    return fail(e, account);
  }
}

export async function POST(req: Request) {
  let account = "";
  try {
    account = isDemo() ? "" : await activeAccount();
    const b = (await req.json()) as { uid?: string; response?: string };
    const uid = String(b.uid || "");
    const response = b.response;
    if (!uid || (response !== "accepted" && response !== "tentative" && response !== "declined")) {
      return Response.json({ error: "uid and response (accepted, tentative or declined) required" }, { status: 400 });
    }
    if (isDemo()) {
      demoAnswers.set(uid, response);
      return Response.json({ status: response });
    }
    return Response.json(await respondToInvite(account, uid, response));
  } catch (e) {
    return fail(e, account);
  }
}
