import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fullPresets,
  DEFAULT_REMINDER_SETTINGS as S,
  cleanChoice,
  cleanSettings,
  decide,
  defaultRemindAt,
  isReminderNote,
  reminderNoteSenders,
  needsFollowUp,
  parseWhen,
  presets,
  replyAfter,
  wallIn,
  wantsAutoReminder,
  whenText,
  zoned,
} from "../lib/remind.ts";

const NY = "America/New_York";
const ny = (y: number, m: number, d: number, h = 0, mi = 0) => zoned(y, m, d, h, mi, NY);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

// The reference day: Friday 16 October 2026, mid-morning in New York (EDT, UTC-4).
const FRI = ny(2026, 10, 16, 10, 30);

test("zoned() turns New York wall time into the right instant, both sides of daylight saving", () => {
  assert.equal(iso(ny(2026, 10, 16, 8)), "2026-10-16T12:00:00.000Z"); // EDT
  assert.equal(iso(ny(2026, 12, 1, 8)), "2026-12-01T13:00:00.000Z"); // EST
  assert.equal(iso(zoned(2026, 10, 16, 8, 0, "Europe/London")), "2026-10-16T07:00:00.000Z");
  const w = wallIn(FRI, NY);
  assert.deepEqual([w.y, w.m, w.d, w.h, w.mi, w.wd], [2026, 10, 16, 10, 30, 5]);
});

test("the default reminder is 2 weekdays later at 8:00 AM", () => {
  // "Quarterly report review" went out Wed Oct 14 and came back Fri Oct 16 at 8:00 AM.
  assert.equal(iso(defaultRemindAt(ny(2026, 10, 14, 15, 12), S)), iso(ny(2026, 10, 16, 8)));
  // 2 days on Friday returns on Tuesday.
  assert.equal(iso(defaultRemindAt(FRI, S)), iso(ny(2026, 10, 20, 8)));
  // Without weekdays only, Friday + 2 is Sunday.
  assert.equal(iso(defaultRemindAt(FRI, { ...S, weekdaysOnly: false })), iso(ny(2026, 10, 18, 8)));
  // Sent on a Saturday: Tuesday (Mon, Tue).
  assert.equal(iso(defaultRemindAt(ny(2026, 10, 17, 9), S)), iso(ny(2026, 10, 20, 8)));
  // Across the end of daylight saving (Nov 1): still 8:00 AM local.
  assert.equal(iso(defaultRemindAt(ny(2026, 10, 30, 9), S)), "2026-11-03T13:00:00.000Z");
});

test("presets on Friday Oct 16", () => {
  const p = presets(FRI, S);
  assert.deepEqual(
    p.map((x) => [x.label, x.at === null ? null : whenText(x.at, FRI, NY)]),
    [
      ["tomorrow", "SAT, 8:00 AM"],
      ["next week", "MON, 8:00 AM"],
      ["this weekend", "SAT, 8:00 AM"],
      ["someday", null],
    ],
  );
  // On a Saturday, "this weekend" is Sunday and "next week" Monday.
  const sat = presets(ny(2026, 10, 17, 9), S);
  assert.equal(iso(sat[2].at), iso(ny(2026, 10, 18, 8)));
  assert.equal(iso(sat[1].at), iso(ny(2026, 10, 19, 8)));
});

test("the iPhone's longer list: later today, in 2 weekdays, in 2 weeks", () => {
  assert.deepEqual(
    fullPresets(FRI, S).map((x) => [x.label, x.at === null ? null : whenText(x.at, FRI, NY)]),
    [
      ["tomorrow", "SAT, 8:00 AM"],
      ["later today", "FRI, 1:00 PM"],
      ["in 2 weekdays", "TUE, 8:00 AM"],
      ["next week", "MON, 8:00 AM"],
      ["this weekend", "SAT, 8:00 AM"],
      ["in 2 weeks", "FRI, OCT 30, 8:00 AM"],
      ["someday", null],
    ],
  );
  // Late in the evening there is no "later today".
  assert.ok(!fullPresets(ny(2026, 10, 16, 22), S).some((x) => x.key === "later today"));
});

test("typed times: 3 days is 3 weekdays (in 3 weekdays, WED 8:00 AM)", () => {
  const r = parseWhen("3 days", FRI, S)!;
  assert.equal(r.label, "in 3 weekdays");
  assert.equal(whenText(r.at, FRI, NY), "WED, 8:00 AM");
  assert.equal(iso(parseWhen("in 3 days", FRI, { ...S, weekdaysOnly: false })!.at), iso(ny(2026, 10, 19, 8)));
});

test("typed times: hours, minutes, clock times, weekdays and dates", () => {
  assert.equal(parseWhen("2 hours", FRI, S)!.at, FRI + 2 * 3_600_000);
  assert.equal(parseWhen("45 min", FRI, S)!.at, FRI + 45 * 60_000);
  assert.equal(iso(parseWhen("8 am", FRI, S)!.at), iso(ny(2026, 10, 17, 8))); // 8 am already passed today
  assert.equal(iso(parseWhen("3pm", FRI, S)!.at), iso(ny(2026, 10, 16, 15)));
  assert.equal(iso(parseWhen("tomorrow 9:30am", FRI, S)!.at), iso(ny(2026, 10, 17, 9, 30)));
  assert.equal(iso(parseWhen("monday", FRI, S)!.at), iso(ny(2026, 10, 19, 8)));
  assert.equal(iso(parseWhen("fri at 2pm", FRI, S)!.at), iso(ny(2026, 10, 23, 14))); // never today
  assert.equal(iso(parseWhen("aug 7", FRI, S)!.at), iso(ny(2027, 8, 7, 8))); // next time it comes round
  assert.equal(iso(parseWhen("Dec 1", FRI, S)!.at), iso(ny(2026, 12, 1, 8)));
  assert.equal(iso(parseWhen("12/1 10am", FRI, S)!.at), iso(ny(2026, 12, 1, 10)));
  assert.equal(iso(parseWhen("1 week", FRI, S)!.at), iso(ny(2026, 10, 23, 8)));
  assert.equal(iso(parseWhen("next week", FRI, S)!.at), iso(ny(2026, 10, 19, 8)));
  assert.equal(iso(parseWhen("1 month", ny(2026, 1, 31, 9), S)!.at), iso(ny(2026, 2, 28, 8)));
  assert.equal(parseWhen("someday", FRI, S)!.at, null);
});

test("text that isn't a time is refused", () => {
  for (const t of ["", "banana", "feb 30", "25:00", "13 pm", "3 days banana"]) assert.equal(parseWhen(t, FRI, S), null, t);
});

test("whenText names the date once it is more than a week out", () => {
  assert.equal(whenText(ny(2026, 12, 1, 8), FRI, NY), "TUE, DEC 1, 8:00 AM");
  assert.equal(whenText(null, FRI, NY), "¯\\_(ツ)_/¯");
});

test("needsFollowUp: questions and requests yes, statements and thanks no", () => {
  const yes = [
    "If this is a fit, could you share your availability and an estimated or fixed fee for the initial review?",
    "Hey Jordan, Any questions on the training outline? Let me know.",
    "Good morning Becca & Robertson. Let me know your availability to link up.",
    "Please send the signed copy when you can.",
    "Looking forward to hearing from you.",
    "What works for you next week",
  ];
  const no = [
    "Thanks, got it.",
    "Here is the one-page summary of the plan. Talk soon.",
    "See https://example.com/page?x=1 for the notes.",
    "",
  ];
  for (const t of yes) assert.equal(needsFollowUp(t), true, t);
  for (const t of no) assert.equal(needsFollowUp(t), false, t);
});

test("auto reminders follow the setting and skip mail only to yourself", () => {
  const mine = new Set(["alex@morganreed.example", "alex.morgan@example.net"]);
  const ask = "Could you send the deck?";
  const todd = [{ email: "drew@patel.example" }];
  assert.equal(wantsAutoReminder(S, ask, todd, mine), true);
  assert.equal(wantsAutoReminder(S, "Sent you the deck.", todd, mine), false);
  assert.equal(wantsAutoReminder(S, ask, [{ email: "Alex.Morgan@Example.net" }], mine), false);
  assert.equal(wantsAutoReminder({ ...S, auto: "none" }, ask, todd, mine), false);
  const ext = { ...S, auto: "external" as const };
  assert.equal(wantsAutoReminder(ext, "FYI", todd, mine, "morganreed.example"), true);
  assert.equal(wantsAutoReminder(ext, "FYI", [{ email: "becca@morganreed.example" }], mine, "morganreed.example"), false);
});

test("reply detection: only someone else's message after the reminder was set counts", () => {
  const mine = new Set(["alex@morganreed.example", "alex.morgan@example.net"]);
  const since = ny(2026, 10, 14, 15);
  const before = { date: since - 3_600_000, fromMe: false, from: { email: "drew@patel.example" } };
  const myFollowUp = { date: since + 3_600_000, fromMe: true, from: { email: "alex@morganreed.example" } };
  const fromMyOtherInbox = { date: since + 7_200_000, fromMe: false, from: { email: "Alex.Morgan@Example.net" } };
  const todd = { date: since + 9_000_000, fromMe: false, from: { email: "drew@patel.example" } };
  assert.equal(replyAfter([before, myFollowUp, fromMyOtherInbox], since, mine), null);
  assert.equal(replyAfter([before, myFollowUp, fromMyOtherInbox, todd], since, mine), todd);
});

test("decide: return when due with no reply, cancel on a reply if no reply, wait otherwise", () => {
  const mine = new Set(["me@x.com"]);
  const since = 1_000;
  const reply = [{ date: 2_000, fromMe: false, from: { email: "them@y.com" } }];
  const due = { remindAt: 5_000, condition: "no_reply" as const, since };
  assert.equal(decide(due, [], mine, 6_000), "return");
  assert.equal(decide(due, [], mine, 4_000), "wait");
  assert.equal(decide(due, reply, mine, 4_000), "cancel"); // a reply cancels before the time too
  assert.equal(decide({ ...due, condition: "always" }, reply, mine, 6_000), "return"); // regardless
  assert.equal(decide({ ...due, remindAt: null }, [], mine, 6_000), "wait"); // someday
});

test("settings and choices from the network are cleaned", () => {
  assert.deepEqual(cleanSettings({ days: "3", hour: 99, tz: "Mars/Base", auto: "external" }), { ...S, days: 3, auto: "external" });
  assert.deepEqual(cleanChoice({ at: 123, condition: "always" }), { at: 123, condition: "always" });
  assert.deepEqual(cleanChoice({ at: null }), { at: null, condition: "no_reply" });
  assert.deepEqual(cleanChoice({ off: true }), { off: true });
  assert.equal(cleanChoice({ at: -5 }), undefined);
  assert.equal(cleanChoice("soon"), undefined);
});

test("another app's reminder note in the thread is not a reply", () => {
  const mine = new Set(["alex@morganreed.example"]);
  const since = ny(2026, 10, 14, 11);
  // As in Alex's "Quarterly report review": another app's reminder added this to the Gmail thread at 8:00 AM Oct 16.
  const notes = reminderNoteSenders(" Reminder@MailApp.example , not-an-address");
  assert.deepEqual([...notes], ["reminder@mailapp.example"]);
  assert.equal(isReminderNote("reminder@mailapp.example", new Set()), false, "unset: nothing is a note");
  assert.equal(isReminderNote("Reminder@MailApp.example", notes), true);
  assert.equal(isReminderNote("drew@patel.example", notes), false);
  // The server reads the senders from REMINDER_NOTE_SENDERS.
  process.env.REMINDER_NOTE_SENDERS = "reminder@mailapp.example";
  const note = { date: ny(2026, 10, 16, 8), fromMe: false, from: { email: "reminder@mailapp.example" } };
  assert.equal(replyAfter([note], since, mine), null);
  assert.equal(decide({ remindAt: ny(2026, 10, 16, 8), condition: "no_reply", since }, [note], mine, ny(2026, 10, 16, 9)), "return");
});

test("a returned reminder says why your own email is back", async () => {
  const { returnedNote } = await import("../lib/remind.ts");
  const tz = "America/New_York";
  const now = Date.parse("2026-10-23T21:00:00Z"); // Fri Oct 23, 5 PM in New York
  const sent = Date.parse("2026-10-20T16:46:00Z"); // Tue Oct 20, 12:46 PM
  assert.equal(returnedNote({ status: "returned", condition: "no_reply", since: sent }, true, now, tz), "No reply · sent Oct 20");
  assert.equal(returnedNote({ status: "returned", condition: "always", since: sent }, true, now, tz), "Reminder · sent Oct 20");
  assert.equal(returnedNote({ status: "returned", condition: "no_reply", since: Date.parse("2026-10-23T13:05:00Z") }, true, now, tz), "No reply · sent 9:05 AM");
  assert.equal(returnedNote({ status: "returned", condition: "no_reply", since: Date.parse("2025-12-30T15:00:00Z") }, true, now, tz), "No reply · sent Dec 30, 2025");
  // Someone wrote back since, still waiting, or nothing set: no tag.
  assert.equal(returnedNote({ status: "returned", condition: "no_reply", since: sent }, false, now, tz), null);
  assert.equal(returnedNote({ status: "pending", condition: "no_reply", since: sent }, true, now, tz), null);
  assert.equal(returnedNote(undefined, true, now, tz), null);
});
