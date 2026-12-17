import type { Invite, InviteResponse } from "./types.ts";

// Reads the text/calendar part that Google Calendar, Outlook and other mail apps attach to invitation
// emails (RFC 5545), so the thread can show the event as a card instead of the raw email.
// Pure, so it is unit-tested.

type Prop = { name: string; params: Record<string, string>; value: string };

// Lines longer than 75 octets continue on the next line after a space or tab.
function unfold(ics: string): string[] {
  return ics.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=a;PARAM="b:c":VALUE — the value starts at the first colon outside quotes.
  let i = 0;
  let quoted = false;
  for (; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) break;
  }
  if (i >= line.length) return null;
  const [name, ...rawParams] = line.slice(0, i).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

const unescape = (s: string) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

// Outlook and Exchange (Teams invites) name zones the Windows way. The common ones, to IANA.
const WINDOWS_ZONES: Record<string, string> = {
  "eastern standard time": "America/New_York",
  "us eastern standard time": "America/Indiana/Indianapolis",
  "central standard time": "America/Chicago",
  "mountain standard time": "America/Denver",
  "us mountain standard time": "America/Phoenix",
  "pacific standard time": "America/Los_Angeles",
  "alaskan standard time": "America/Anchorage",
  "hawaiian standard time": "Pacific/Honolulu",
  "atlantic standard time": "America/Halifax",
  "newfoundland standard time": "America/St_Johns",
  "canada central standard time": "America/Regina",
  "central standard time (mexico)": "America/Mexico_City",
  "sa pacific standard time": "America/Bogota",
  "e. south america standard time": "America/Sao_Paulo",
  "argentina standard time": "America/Buenos_Aires",
  "utc": "UTC",
  "coordinated universal time": "UTC",
  "gmt standard time": "Europe/London",
  "greenwich standard time": "Atlantic/Reykjavik",
  "w. europe standard time": "Europe/Berlin",
  "romance standard time": "Europe/Paris",
  "central europe standard time": "Europe/Budapest",
  "central european standard time": "Europe/Warsaw",
  "e. europe standard time": "Europe/Chisinau",
  "gtb standard time": "Europe/Bucharest",
  "fle standard time": "Europe/Kiev",
  "russian standard time": "Europe/Moscow",
  "israel standard time": "Asia/Jerusalem",
  "south africa standard time": "Africa/Johannesburg",
  "arabian standard time": "Asia/Dubai",
  "india standard time": "Asia/Kolkata",
  "singapore standard time": "Asia/Singapore",
  "china standard time": "Asia/Shanghai",
  "tokyo standard time": "Asia/Tokyo",
  "korea standard time": "Asia/Seoul",
  "aus eastern standard time": "Australia/Sydney",
  "e. australia standard time": "Australia/Brisbane",
  "w. australia standard time": "Australia/Perth",
  "new zealand standard time": "Pacific/Auckland",
};

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

// An IANA zone for a TZID as calendars write it: IANA already, a Windows name, Outlook's
// "(UTC-05:00) Eastern Time (US & Canada)" label, or Microsoft's "/Microsoft/…" prefix. Null if unknown.
export function ianaZone(raw: string): string | null {
  const tz = raw.trim();
  for (const candidate of [tz, tz.replace(/^\/[^/]+\//, "")]) if (candidate && validZone(candidate)) return candidate;
  const name = tz.replace(/^\(UTC[^)]*\)\s*/i, "").toLowerCase().trim();
  if (WINDOWS_ZONES[name]) return WINDOWS_ZONES[name];
  if (/eastern/.test(name)) return "America/New_York";
  if (/central/.test(name) && /us|canada|america/.test(name)) return "America/Chicago";
  if (/mountain/.test(name)) return "America/Denver";
  if (/pacific/.test(name) && /us|canada|america/.test(name)) return "America/Los_Angeles";
  return null;
}

// Wall-clock time in an IANA zone to epoch ms (DST-correct; two passes settle the offset).
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const offsetAt = (t: number) => {
    try {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
          .formatToParts(new Date(t))
          .map((p) => [p.type, p.value]),
      );
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second) - t;
    } catch {
      return 0; // not a zone Intl knows; callers resolve names with ianaZone() first
    }
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t);
  return t;
}

// TZID -> UTC offset in minutes from the invite's own VTIMEZONE, for zones we can't name.
type ZoneOffsets = Record<string, { standard?: number; daylight?: number }>;

function parseDate(p: Prop | undefined, offsets: ZoneOffsets = {}): { ms: number; allDay: boolean; tz: string } | null {
  if (!p) return null;
  const v = p.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return { ms: Date.UTC(+y, +mo - 1, +d), allDay: true, tz: "UTC" };
  if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false, tz: "UTC" };
  const tzid = p.params.TZID || "UTC";
  const zone = ianaZone(tzid);
  if (zone) return { ms: zonedToUtc(+y, +mo, +d, +h, +mi, +s, zone), allDay: false, tz: zone };
  // Unknown name: use the offset the invite itself declares (daylight in the northern summer months).
  const o = offsets[tzid];
  const summer = +mo >= 4 && +mo <= 10;
  const offset = (summer ? (o?.daylight ?? o?.standard) : (o?.standard ?? o?.daylight)) ?? 0;
  return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) - offset * 60_000, allDay: false, tz: tzid };
}

const mailto = (v: string) => v.replace(/^mailto:/i, "").trim().toLowerCase();

const PARTSTAT: Record<string, InviteResponse> = {
  ACCEPTED: "accepted",
  TENTATIVE: "tentative",
  DECLINED: "declined",
  "NEEDS-ACTION": "needsAction",
};

// Google appends its own conferencing and "Invitation from Google Calendar" footer to the
// description, between "-::~:~::~" rules. Keep only what the organizer wrote.
function cleanDescription(s: string): string {
  const cut = s.search(/-::~:~::~/);
  const body = cut >= 0 ? s.slice(0, cut) : s;
  return body
    .replace(/<br\s*\/?>/gi, "\n")
    // A tag can't run past the next '<' (SEC.2: /<[^>]+>/ was quadratic on a DESCRIPTION full of '<').
    .replace(/<[^<>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const VIDEO_HOST = /zoom\.us\/[jw]\/|meet\.google\.com\/|teams\.microsoft\.com\/l\/meetup-join|teams\.live\.com\/meet|webex\.com\/(?:meet|join)/i;

// The first meeting link in a text: each web address once, then checked for a meeting host. Same
// result as the single pattern it replaces, without rescanning a long address from every "https://"
// in it (SEC.2).
export function videoLink(text: string): string {
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) if (VIDEO_HOST.test(m[0])) return m[0];
  return "";
}

// What an invitation's own text may be at most before it is read: no real one comes close.
export const MAX_INVITE_TEXT = 20_000;

export function parseInvite(ics: string, me: string): Invite | null {
  const lines = unfold(ics);
  // VTIMEZONE offsets, used only when a TZID isn't a name we recognise.
  const offsets: ZoneOffsets = {};
  let zoneId = "";
  let part: "standard" | "daylight" | "" = "";
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    const v = p.value.trim().toUpperCase();
    if (p.name === "BEGIN" && v === "VEVENT") break;
    if (p.name === "TZID") zoneId = p.value.trim();
    else if (p.name === "BEGIN" && (v === "STANDARD" || v === "DAYLIGHT")) part = v === "STANDARD" ? "standard" : "daylight";
    else if (p.name === "END" && (v === "STANDARD" || v === "DAYLIGHT")) part = "";
    else if (p.name === "TZOFFSETTO" && zoneId && part) {
      const m = p.value.trim().match(/^([+-])(\d{2})(\d{2})/);
      if (m) (offsets[zoneId] ??= {})[part] = (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]);
    }
  }
  let method = "";
  let inEvent = false;
  let depth = 0;
  const props: Prop[] = [];
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "METHOD" && !inEvent) method = p.value.trim().toUpperCase();
    if (p.name === "BEGIN" && p.value.trim().toUpperCase() === "VEVENT") {
      if (inEvent) break; // only the first event (recurrence exceptions follow)
      inEvent = true;
      continue;
    }
    if (!inEvent) continue;
    if (p.name === "BEGIN") depth++; // VALARM inside the event
    else if (p.name === "END" && depth > 0) depth--;
    else if (p.name === "END") break;
    else if (depth === 0) props.push(p);
  }
  if (!inEvent) return null;
  const get = (n: string) => props.find((p) => p.name === n);
  const all = (n: string) => props.filter((p) => p.name === n);
  const start = parseDate(get("DTSTART"), offsets);
  if (!start) return null;
  const end = parseDate(get("DTEND"), offsets) || { ...start, ms: start.ms + (start.allDay ? 86_400_000 : 3_600_000) };
  const me_ = me.toLowerCase();
  const org = get("ORGANIZER");
  const attendees = all("ATTENDEE")
    .map((a) => ({
      name: a.params.CN && a.params.CN.toLowerCase() !== mailto(a.value) ? a.params.CN : "",
      email: mailto(a.value),
      status: PARTSTAT[(a.params.PARTSTAT || "NEEDS-ACTION").toUpperCase()] || "needsAction",
      self: mailto(a.value) === me_,
    }))
    .filter((a) => a.email.includes("@"));
  const rawDescription = unescape((get("DESCRIPTION")?.value || "").slice(0, MAX_INVITE_TEXT));
  const location = unescape((get("LOCATION")?.value || "").slice(0, MAX_INVITE_TEXT)).trim();
  const conference = get("X-GOOGLE-CONFERENCE")?.value.trim() || videoLink(location) || videoLink(rawDescription) || "";
  return {
    uid: get("UID")?.value.trim() || "",
    method: method || "REQUEST",
    status: (get("STATUS")?.value.trim().toUpperCase() || "CONFIRMED") as Invite["status"],
    summary: unescape(get("SUMMARY")?.value || "").trim() || "(no title)",
    start: start.ms,
    end: end.ms,
    allDay: start.allDay,
    timezone: start.tz,
    location,
    description: cleanDescription(rawDescription),
    conferenceUrl: conference,
    organizer: org ? { name: org.params.CN && org.params.CN.toLowerCase() !== mailto(org.value) ? org.params.CN : "", email: mailto(org.value) } : null,
    attendees,
    myStatus: attendees.find((a) => a.self)?.status || null,
  };
}
