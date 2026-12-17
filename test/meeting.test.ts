import { test } from "node:test";
import assert from "node:assert/strict";
import { addMinutes, findMeetingTime, findPlace, meetingPrefill, meetingTitle, nextFreeSlot, ownText, threadGuests, whenLabel } from "../lib/meeting.ts";
import { zoned } from "../lib/remind.ts";

const NY = "America/New_York";
// The example thread: a client's "Thank you" sent Wednesday 28 October 2026 at 3:00 PM (EDT).
const WED = zoned(2026, 10, 28, 15, 0, NY);
const when = (text: string, sent = WED) => {
  const g = findMeetingTime(text, sent, NY);
  return g && [g.date, g.time, g.end, g.timezone].filter((x) => x !== null).join(" ");
};

const MATT = `Alex:

Thanks very much for your time today.

Let's plan to meet back at the office next Wednesday at 1:00 pm to go over your findings and recommendations.

Matt Grayson, VP – Project Development
Harbor Build & Remodel, Inc.
410 King Street  Charleston, SC  29403
c: 843.555.0142
Matt@HarborBuild.example
www.harborbuild.example

Built to last.`;

test("the example thread: next Wednesday at 1:00 pm is November 4th at 1 PM", () => {
  const g = findMeetingTime(MATT, WED, NY)!;
  assert.equal(g.date, "2026-11-04");
  assert.equal(g.time, "13:00");
  assert.equal(g.phrase, "next Wednesday at 1:00 pm");
});

test("November 4th at 1 pm, and the other ways people write it", () => {
  assert.equal(when("Could we do November 4th at 1 pm?"), "2026-11-04 13:00");
  assert.equal(when("Nov 4 at 1pm works for me"), "2026-11-04 13:00");
  assert.equal(when("How about Nov. 4, 1:00 PM?"), "2026-11-04 13:00");
  assert.equal(when("Wednesday, November 4 at 1:00 p.m."), "2026-11-04 13:00");
  assert.equal(when("the 4th of November at 1pm"), "2026-11-04 13:00");
  assert.equal(when("Free 11/4 at 1:30pm"), "2026-11-04 13:30");
  assert.equal(when("Let's say 11/4/2026 13:00"), "2026-11-04 13:00");
});

test("weekdays and relative days count from the day the email was sent", () => {
  assert.equal(when("Tuesday at 2 works"), "2026-11-03 14:00"); // bare 2 is the afternoon
  assert.equal(when("Can you do Friday at 10?"), "2026-10-30 10:00");
  assert.equal(when("tomorrow 10:30am ET"), "2026-10-29 10:30 America/New_York");
  assert.equal(when("Tomorrow at 9:30 AM PT?"), "2026-10-29 09:30 America/Los_Angeles");
  assert.equal(when("this Friday at noon"), "2026-10-30 12:00");
  assert.equal(when("Wednesday at 4pm"), "2026-11-04 16:00"); // sent on a Wednesday: the next one
  assert.equal(when("today at 5pm"), "2026-10-28 17:00");
  assert.equal(when("Thu 11/5 at 2p CT"), "2026-11-05 14:00 America/Chicago");
  // Sent on a Friday, "next Wednesday" is the Wednesday of the coming week.
  assert.equal(when("next Wednesday at 1", zoned(2026, 10, 30, 9, 0, NY)), "2026-11-04 13:00");
  // Sent on a Monday, "next Wednesday" is the one in the week after.
  assert.equal(when("next Wednesday at 1", zoned(2026, 10, 26, 9, 0, NY)), "2026-11-04 13:00");
});

test("ranges give the end time too", () => {
  assert.equal(when("Thursday 1-2pm?"), "2026-10-29 13:00 14:00");
  assert.equal(when("Nov 6, 11-12pm"), "2026-11-06 11:00 12:00");
  assert.equal(when("Monday from 10:00 to 11:30 AM EST"), "2026-11-02 10:00 11:30 America/New_York");
});

test("a time alone is today if still ahead, else tomorrow; a day alone has no time", () => {
  assert.equal(when("Can we talk at 4:30pm?"), "2026-10-28 16:30");
  assert.equal(when("Can we talk at 9am?"), "2026-10-29 09:00");
  assert.equal(when("Are you around Monday?"), "2026-11-02");
  assert.equal(when("Free on Dec 3"), "2026-12-03");
});

test("no proposal: plain thanks, phone numbers, prices, past dates, quoted replies", () => {
  assert.equal(when("Thanks very much for your time today."), null);
  assert.equal(when("Call me at 843.555.0142 or 843-555-0142."), null);
  assert.equal(when("The 2 options are $1.50 and 3 people at 20%"), null);
  assert.equal(when("We met on Oct 2 at 3pm."), null);
  assert.equal(when("Sounds good!\n\nOn Tue, Oct 27, 2026 at 3:00 PM Matt <m@x.com> wrote:\n> Friday at 2?"), null);
  assert.equal(when("Sounds good!\n> Let's do Friday at 2"), null);
});

test("ownText stops at the quoted reply", () => {
  assert.equal(ownText("Yes!\n\nOn Wed, Oct 28, 2026 at 3:00 PM Matt Grayson <matt@x.com>\nwrote:\n> hi").trim(), "Yes!");
  assert.equal(ownText("Ok\n-----Original Message-----\nFrom: a").trim(), "Ok");
  assert.equal(ownText("Ok\nFrom: Bob <b@x.com>\nSent: Monday\nhi").trim(), "Ok");
});

test("place: the sender's office address for 'at the office', a named spot, or a video tool", () => {
  assert.deepEqual(findPlace(MATT), { location: "410 King Street Charleston, SC 29403", inPerson: true, video: null });
  assert.equal(findPlace("Let's grab coffee at Kudu Coffee on Vanderhorst tomorrow at 9").location, "Kudu Coffee on Vanderhorst");
  assert.equal(findPlace("Meet at 40 Harbor Street, Charleston, SC 29401 at noon").location, "40 Harbor Street, Charleston, SC 29401");
  assert.deepEqual(findPlace("Send me a Zoom for Tuesday at 2"), { location: "", inPerson: false, video: "zoom" });
  assert.equal(findPlace("Google Meet is easiest for us").video, "meet");
  assert.deepEqual(findPlace("Thanks for the notes. 123 Main St is our billing address."), { location: "", inPerson: false, video: null });
});

const person = (email: string, name = "") => ({ email, name });
const MINE = new Set(["alex@morganreed.example", "alex.morgan@example.net"]);
const THREAD = [
  { from: person("alex@morganreed.example", "Alex Morgan"), to: [person("matt@harborbuild.example")], cc: [person("rob@harborbuild.example", "Rob")], date: WED - 3_600_000, text: "Thanks for having me." },
  {
    from: person("matt@harborbuild.example", "Matt Grayson"),
    to: [person("alex@morganreed.example", "Alex Morgan")],
    cc: [person("Rob@HarborBuild.example"), person("patrick@harborbuild.example", "Patrick")],
    date: WED,
    text: MATT,
  },
];

test("guests: everyone on the thread, once, minus Alex's own inboxes", () => {
  assert.deepEqual(threadGuests(THREAD, MINE), [
    { email: "matt@harborbuild.example", name: "Matt Grayson" },
    { email: "rob@harborbuild.example", name: "Rob" },
    { email: "patrick@harborbuild.example", name: "Patrick" },
  ]);
});

test("prefill for the example thread: subject, three guests, Nov 4 1 PM, in person at the office", () => {
  const p = meetingPrefill("Re: Thank you", THREAD, MINE, NY);
  assert.equal(p.title, "Thank you");
  assert.equal(p.guests.length, 3);
  assert.equal(p.when?.date, "2026-11-04");
  assert.equal(p.when?.time, "13:00");
  assert.equal(p.place.location, "410 King Street Charleston, SC 29403");
  assert.equal(p.video, "none");
  assert.equal(meetingPrefill("Intro", [{ ...THREAD[1], text: "Zoom Friday at 10?" }], MINE, NY).video, "zoom");
  assert.equal(meetingPrefill("Intro", [{ ...THREAD[1], text: "Nice to meet you." }], MINE, NY).when, null);
});

test("meetingTitle drops reply and forward prefixes", () => {
  assert.equal(meetingTitle("RE: Fwd: Thank you"), "Thank you");
  assert.equal(meetingTitle(""), "Meeting");
});

test("nextFreeSlot: an hour out, on the half hour, weekdays 9 to 5, around busy time", () => {
  const busy = [{ start: zoned(2026, 10, 29, 9, 0, NY), end: zoned(2026, 10, 29, 10, 0, NY) }];
  assert.deepEqual(nextFreeSlot(busy, zoned(2026, 10, 28, 16, 40, NY), 30, NY), { date: "2026-10-29", time: "10:00" });
  assert.deepEqual(nextFreeSlot([], zoned(2026, 10, 28, 10, 5, NY), 30, NY), { date: "2026-10-28", time: "11:30" });
  assert.deepEqual(nextFreeSlot([], zoned(2026, 10, 30, 16, 50, NY), 30, NY), { date: "2026-11-02", time: "09:00" }); // Friday evening → Monday
});

test("addMinutes and whenLabel", () => {
  assert.deepEqual(addMinutes("2026-11-04", "23:45", 30), { date: "2026-11-05", time: "00:15" });
  assert.equal(whenLabel("2026-11-04", "13:00", "13:30"), "Wed, Nov 4 · 1:00 – 1:30 PM");
  assert.equal(whenLabel("2026-11-04", "11:30", "12:30"), "Wed, Nov 4 · 11:30 AM – 12:30 PM");
});
