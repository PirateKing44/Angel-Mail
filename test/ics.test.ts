import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInvite, zonedToUtc } from "../lib/ics.ts";

// Shaped like the invitation Google Calendar sends for an event with Zoom conferencing.
const GOOGLE = [
  "BEGIN:VCALENDAR",
  "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
  "VERSION:2.0",
  "CALSCALE:GREGORIAN",
  "METHOD:REQUEST",
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "DTSTART;TZID=America/New_York:20261016T113000",
  "DTEND;TZID=America/New_York:20261016T120000",
  "DTSTAMP:20261015T034618Z",
  "ORGANIZER;CN=alex@morganreed.example:mailto:alex@morganreed.example",
  "UID:8tfh7bf5bbos48ful1gpk5s13k@google.com",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=",
  " TRUE;CN=alex.morgan@example.net;X-NUM-GUESTS=0:mailto:alex.morgan@example.net",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=\"Sam, Q\";X-NUM-GUESTS=0:mailto:sam@example.com",
  "DESCRIPTION:Agenda: pricing\\, timeline\\n\\nSecond line\\n\\n-::~:~::~:~:~:~:~:~:~:~:~:~:~",
  " :~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~::~:~::-\\nJoin Zoom Meeting: https://us06",
  " web.zoom.us/j/87086676642?pwd=abc\\n-::~:~::~:~::-",
  "LOCATION:https://us06web.zoom.us/j/87086676642?pwd=abc",
  "SEQUENCE:0",
  "STATUS:CONFIRMED",
  "SUMMARY:Sterling Mail tracking test 2",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:This is an event reminder",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("reads a Google Calendar invitation", () => {
  const inv = parseInvite(GOOGLE, "Alex.Morgan@Example.net");
  assert.ok(inv);
  assert.equal(inv.summary, "Sterling Mail tracking test 2");
  assert.equal(inv.uid, "8tfh7bf5bbos48ful1gpk5s13k@google.com");
  assert.equal(new Date(inv.start).toISOString(), "2026-10-16T15:30:00.000Z"); // 11:30 EDT
  assert.equal(inv.end - inv.start, 30 * 60_000);
  assert.equal(inv.description, "Agenda: pricing, timeline\n\nSecond line"); // Google footer removed, not the VALARM text
  assert.equal(inv.conferenceUrl, "https://us06web.zoom.us/j/87086676642?pwd=abc");
  assert.equal(inv.myStatus, "needsAction");
  assert.deepEqual(
    inv.attendees.map((a) => [a.email, a.name, a.status, a.self]),
    [
      ["alex.morgan@example.net", "", "needsAction", true],
      ["sam@example.com", "Sam, Q", "accepted", false],
    ],
  );
  assert.equal(inv.organizer?.email, "alex@morganreed.example");
});

test("all-day, UTC and cancelled events", () => {
  const ics = (body: string) => `BEGIN:VCALENDAR\nMETHOD:CANCEL\nBEGIN:VEVENT\n${body}\nEND:VEVENT\nEND:VCALENDAR`;
  const allDay = parseInvite(ics("DTSTART;VALUE=DATE:20261020\nSUMMARY:Offsite\nSTATUS:CANCELLED"), "me@x.com");
  assert.equal(allDay?.allDay, true);
  assert.equal(allDay?.method, "CANCEL");
  assert.equal(allDay?.status, "CANCELLED");
  assert.equal(allDay?.myStatus, null);
  const utc = parseInvite(ics("DTSTART:20261020T140000Z\nDTEND:20261020T150000Z"), "me@x.com");
  assert.equal(new Date(utc!.start).toISOString(), "2026-10-20T14:00:00.000Z");
  assert.equal(utc?.summary, "(no title)");
  assert.equal(parseInvite("BEGIN:VCALENDAR\nEND:VCALENDAR", "me@x.com"), null);
});

test("zone conversion handles daylight saving", () => {
  assert.equal(new Date(zonedToUtc(2026, 7, 1, 9, 0, 0, "America/New_York")).toISOString(), "2026-07-01T13:00:00.000Z");
  assert.equal(new Date(zonedToUtc(2026, 12, 1, 9, 0, 0, "America/New_York")).toISOString(), "2026-12-01T14:00:00.000Z");
  assert.equal(new Date(zonedToUtc(2026, 12, 1, 9, 0, 0, "Not/AZone")).toISOString(), "2026-12-01T09:00:00.000Z");
});

// Shaped like the invitation Outlook / Microsoft Teams sends: Windows zone names.
const OUTLOOK = (tzid: string, tzblock = true) =>
  [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "PRODID:Microsoft Exchange Server 2010",
    ...(tzblock
      ? [
          "BEGIN:VTIMEZONE",
          `TZID:${tzid}`,
          "BEGIN:STANDARD",
          "DTSTART:16010101T020000",
          "TZOFFSETFROM:-0400",
          "TZOFFSETTO:-0500",
          "END:STANDARD",
          "BEGIN:DAYLIGHT",
          "DTSTART:16010101T020000",
          "TZOFFSETFROM:-0500",
          "TZOFFSETTO:-0400",
          "END:DAYLIGHT",
          "END:VTIMEZONE",
        ]
      : []),
    "BEGIN:VEVENT",
    "ORGANIZER;CN=Kenneth Howie:mailto:khowie@example.com",
    "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=alex@morganreed.example:mailto:alex@morganreed.example",
    "SUMMARY;LANGUAGE=en-US:Alex / Ken Catch Up",
    `DTSTART;TZID=${/[:;,]/.test(tzid) ? `"${tzid}"` : tzid}:20261026T140000`,
    `DTEND;TZID=${/[:;,]/.test(tzid) ? `"${tzid}"` : tzid}:20261026T143000`,
    "UID:040000008200E00074C5B7101A82E008",
    "LOCATION:Microsoft Teams Meeting",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

test("Outlook / Teams invites with Windows zone names keep the right time", () => {
  // 2:00 PM Eastern on Oct 26 (daylight time) is 18:00 UTC; it used to read as 14:00 UTC (10 AM).
  for (const tzid of ["Eastern Standard Time", "(UTC-05:00) Eastern Time (US & Canada)", "America/New_York"]) {
    const inv = parseInvite(OUTLOOK(tzid), "alex@morganreed.example");
    assert.equal(new Date(inv!.start).toISOString(), "2026-10-26T18:00:00.000Z", tzid);
    assert.equal(inv!.end - inv!.start, 30 * 60_000, tzid);
  }
  // A name we don't know falls back to the offsets the invite declares.
  const custom = parseInvite(OUTLOOK("Some Custom Zone"), "alex@morganreed.example");
  assert.equal(new Date(custom!.start).toISOString(), "2026-10-26T18:00:00.000Z");
});

test("zone names resolve to IANA", async () => {
  const { ianaZone } = await import("../lib/ics.ts");
  assert.equal(ianaZone("Pacific Standard Time"), "America/Los_Angeles");
  assert.equal(ianaZone("Central Standard Time"), "America/Chicago");
  assert.equal(ianaZone("GMT Standard Time"), "Europe/London");
  assert.equal(ianaZone("/mozilla.org/20050126_1/America/Chicago"), null);
  assert.equal(ianaZone("Europe/Paris"), "Europe/Paris");
  assert.equal(ianaZone("Nowhere Time"), null);
});
