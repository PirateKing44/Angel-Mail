import { test } from "node:test";
// The sealed columns need a key; a server with nothing set up has none (no demo key since SELF.1).
process.env.SESSION_SECRET ??= "test-session-secret-that-is-long-enough-0123456789";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../lib/migrations.ts";
import {
  CANCEL_SQL,
  CLAIM_DUE_SQL,
  FINISH_SQL,
  FOR_DRAFTS_SQL,
  INSERT_SQL,
  LIST_SQL,
  MAX_AHEAD_MS,
  PURGE_SQL,
  REPLACE_SQL,
  STUCK_SQL,
  parseSendTime,
  pickedTime,
  pickerValues,
  sendLaterPresets,
  sendTimeProblem,
  sendTimeText,
} from "../lib/sendlater.ts";
import { scheduledIn, scheduledOut } from "../lib/stored.ts";
import { CLAIM_SCHEDULED_SQL, CLAIM_SQL, CLAIM_STATUS, REVISE_SQL, SCHEDULE_ITEM_SQL, UNSCHEDULE_ITEM_SQL } from "../lib/queue.ts";

const NY = "America/New_York";
const at = (iso: string) => Date.parse(iso);
const local = (ms: number, tz = NY) => new Date(ms).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

test("presets: tomorrow morning is 8:00 AM in the writer's zone, Monday morning the next Monday", () => {
  // Tuesday Nov 10, 2026, 9:00 PM in New York.
  const now = at("2026-11-11T02:00:00Z");
  const p = Object.fromEntries(sendLaterPresets(now, NY).map((o) => [o.key, local(o.at)]));
  assert.equal(p.tomorrow, "Wed, Nov 11, 8:00 AM");
  assert.equal(p["tomorrow-pm"], "Wed, Nov 11, 1:00 PM");
  assert.equal(p.monday, "Mon, Nov 16, 8:00 AM");
  assert.equal(p.hour, "Tue, Nov 10, 10:00 PM");
  // Too late in the day for this afternoon or this evening.
  assert.equal(p.afternoon, undefined);
  assert.equal(p.evening, undefined);
});

test("presets: in the morning there is this afternoon and this evening; Sunday's Monday is tomorrow's week after", () => {
  const morning = at("2026-11-10T14:00:00Z"); // Tue 9:00 AM New York
  const keys = sendLaterPresets(morning, NY).map((o) => o.key);
  assert.deepEqual(keys, ["hour", "afternoon", "evening", "tomorrow", "tomorrow-pm", "monday"]);
  // Sunday: tomorrow morning is Monday, so "Monday morning" is the one after.
  const sunday = at("2026-11-15T15:00:00Z");
  const p = Object.fromEntries(sendLaterPresets(sunday, NY).map((o) => [o.key, local(o.at)]));
  assert.equal(p.tomorrow, "Mon, Nov 16, 8:00 AM");
  assert.equal(p.monday, "Mon, Nov 23, 8:00 AM");
  // Every preset is ahead.
  for (const o of sendLaterPresets(sunday, NY)) assert.ok(o.at > sunday, o.key);
});

test("typed times: mornings at 8 unless a time is given, never in the past or 'someday'", () => {
  const now = at("2026-11-11T02:00:00Z"); // Tue 9:00 PM New York
  assert.equal(local(parseSendTime("tomorrow", now, NY)!.at), "Wed, Nov 11, 8:00 AM");
  assert.equal(local(parseSendTime("tomorrow 8am", now, NY)!.at), "Wed, Nov 11, 8:00 AM");
  assert.equal(local(parseSendTime("fri 3:30pm", now, NY)!.at), "Fri, Nov 13, 3:30 PM");
  assert.equal(local(parseSendTime("dec 1 9am", now, NY)!.at), "Tue, Dec 1, 9:00 AM");
  assert.equal(parseSendTime("tomorrow", now, NY)!.label, "Tomorrow");
  assert.equal(parseSendTime("someday", now, NY), null);
  assert.equal(parseSendTime("banana", now, NY), null);
  assert.equal(parseSendTime("", now, NY), null);
});

test("pickers: an exact day and time in the writer's zone, round trip, bad input refused", () => {
  const t = pickedTime("2026-11-12", "08:00", NY)!;
  assert.equal(new Date(t).toISOString(), "2026-11-12T13:00:00.000Z");
  assert.deepEqual(pickerValues(t, NY), { date: "2026-11-12", time: "08:00" });
  // The same wall time in Los Angeles is three hours later.
  assert.equal(pickedTime("2026-11-12", "08:00", "America/Los_Angeles")! - t, 3 * 3_600_000);
  // Summer time: 8:00 AM in July is 12:00 UTC.
  assert.equal(new Date(pickedTime("2027-07-01", "08:00", NY)!).toISOString(), "2027-07-01T12:00:00.000Z");
  assert.equal(pickedTime("2026-02-30", "08:00", NY), null);
  assert.equal(pickedTime("2026-11-12", "25:00", NY), null);
  assert.equal(pickedTime("tomorrow", "08:00", NY), null);
});

test("sendTimeProblem: a time ahead within a year; the past and nonsense refused", () => {
  const now = at("2026-11-11T02:00:00Z");
  assert.equal(sendTimeProblem(now + 3_600_000, now), null);
  assert.equal(sendTimeProblem(now - 30_000, now), null); // a slow request still counts
  assert.match(sendTimeProblem(now - 3_600_000, now)!, /passed/);
  assert.match(sendTimeProblem(now + MAX_AHEAD_MS + 1, now)!, /year/);
  assert.match(sendTimeProblem("8am", now)!, /Pick/);
  assert.match(sendTimeProblem(NaN, now)!, /Pick/);
});

test("sendTimeText: today, tomorrow, a weekday this week, then the date", () => {
  const now = at("2026-11-11T02:00:00Z"); // Tue 9:00 PM New York
  assert.equal(sendTimeText(at("2026-11-11T03:00:00Z"), now, NY), "Today, 10:00 PM");
  assert.equal(sendTimeText(at("2026-11-11T13:00:00Z"), now, NY), "Tomorrow, 8:00 AM");
  assert.equal(sendTimeText(at("2026-11-13T13:00:00Z"), now, NY), "Friday, 8:00 AM");
  assert.equal(sendTimeText(at("2026-11-23T13:00:00Z"), now, NY), "Mon, Nov 23, 8:00 AM");
  assert.equal(sendTimeText(at("2027-01-04T13:00:00Z"), now, NY), "Mon, Jan 4, 2027, 8:00 AM");
});

async function db() {
  const pg = new PGlite();
  await migrate(pg);
  const run = async (text: string, params: unknown[] = []) => (await pg.query<Record<string, unknown>>(text, params)).rows;
  return { pg, run };
}

const mail = { to: [{ name: "Jamie", email: "jamie@example.com" }], cc: [], bcc: [], subject: "Proposal", html: "<div>Here it is</div>", snippetIds: [], track: true };

test("the table: the email is sealed, a due one is claimed exactly once, and only a waiting one can be cancelled", async () => {
  const { pg, run } = await db();
  const past = Date.now() - 60_000;
  const later = Date.now() + 3_600_000;
  await run(INSERT_SQL, ["a", "alex@example.com", "alex@example.com", "d1", null, past, scheduledIn.mail(mail), null]);
  await run(INSERT_SQL, ["b", "alex@example.com", "alex@example.com", "d2", null, later, scheduledIn.mail(mail), null]);
  // Sealed at rest, opened on the way out.
  const [raw] = await run("select payload::text as p from scheduled_sends where id = 'a'");
  assert.ok(!String(raw.p).includes("Here it is"));
  assert.deepEqual(scheduledOut<typeof mail>((await run("select * from scheduled_sends where id = 'a'"))[0] as { payload: unknown }).mail, mail);

  // Two runners at once: one gets it, the other nothing. The one not due yet stays.
  const [one, two] = await Promise.all([run(CLAIM_DUE_SQL, [10, ""]), run(CLAIM_DUE_SQL, [10, ""])]);
  assert.equal(one.length + two.length, 1);
  assert.equal((one[0] || two[0]).id, "a");
  assert.equal((await run(CLAIM_DUE_SQL, [10, ""])).length, 0);
  // Going out: too late to cancel. Waiting: cancelled once.
  assert.equal((await run(CANCEL_SQL, ["alex@example.com", "a"])).length, 0);
  assert.equal((await run(CANCEL_SQL, ["someone@example.com", "b"])).length, 0);
  assert.equal((await run(CANCEL_SQL, ["alex@example.com", "b"])).length, 1);
  assert.equal((await run(CANCEL_SQL, ["alex@example.com", "b"])).length, 0);
  await run(FINISH_SQL, ["a", "sent", null, "t9"]);
  const [a] = await run("select status, sent_thread_id from scheduled_sends where id = 'a'");
  assert.deepEqual(a, { status: "sent", sent_thread_id: "t9" });
  // A finished one isn't finished again.
  await run(FINISH_SQL, ["a", "failed", null, null]);
  assert.equal((await run("select status from scheduled_sends where id = 'a'"))[0].status, "sent");
  await pg.close();
});

test("the table: one owner's claim, the same draft scheduled again, a stuck send, the folder, the purge", async () => {
  const { pg, run } = await db();
  const past = Date.now() - 60_000;
  const sealed = scheduledIn.mail(mail);
  await run(INSERT_SQL, ["x1", "alex@example.com", "alex@example.com", "d1", null, past, sealed, null]);
  await run(INSERT_SQL, ["y1", "sam@example.com", "sam@example.com", "d9", null, past, sealed, null]);
  // The Inbox loading claims only its owner's.
  const mine = await run(CLAIM_DUE_SQL, [10, "alex@example.com"]);
  assert.deepEqual(mine.map((r) => r.id), ["x1"]);
  // A second schedule of the same draft replaces the waiting one.
  await run(INSERT_SQL, ["x2", "alex@example.com", "alex@example.com", "d2", null, Date.now() + 60_000, sealed, null]);
  await run(INSERT_SQL, ["x3", "alex@example.com", "alex@example.com", "d2", null, Date.now() + 120_000, sealed, null]);
  await run(REPLACE_SQL, ["alex@example.com", "alex@example.com", "d2", "x3"]);
  assert.equal((await run("select status from scheduled_sends where id = 'x2'"))[0].status, "cancelled");
  // Drafts rows learn which are scheduled; the folder lists what is still to go, soonest first.
  assert.deepEqual((await run(FOR_DRAFTS_SQL, ["alex@example.com", "alex@example.com", ["d2", "d7"]])).map((r) => r.id), ["x3"]);
  assert.deepEqual((await run(LIST_SQL, ["alex@example.com", "alex@example.com"])).map((r) => r.id), ["x1", "x3"]);
  // x1 was claimed long ago and never finished: failed, not retried.
  await run("update scheduled_sends set claimed_at = now() - interval '20 minutes' where id = 'x1'");
  assert.deepEqual((await run(STUCK_SQL, [scheduledIn.error("look in Sent")])).map((r) => r.id), ["x1"]);
  assert.equal((await run(CLAIM_DUE_SQL, [10, ""])).map((r) => r.id).join(), "y1");
  // Old finished rows go; waiting and failed ones stay.
  await run("update scheduled_sends set updated_at = now() - interval '40 days'");
  await run(PURGE_SQL);
  assert.deepEqual((await run("select id from scheduled_sends order by id")).map((r) => r.id), ["x1", "x3", "y1"]);
  await pg.close();
});

test("only the owner's session schedules: the routes need it, and nothing on the agent side can", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("app/api/scheduled/route.ts"), /requireEmail\(\)/);
  assert.match(read("app/api/scheduled/[id]/route.ts"), /requireEmail\(\)/);
  // MCP has no way to schedule a send (agents only queue for the owner, AGENTS.md rule 4).
  assert.doesNotMatch(read("lib/agent.ts"), /scheduleSend|scheduledsends/);
  // Sending at the time goes through the one send path, recorded as the owner's scheduled send.
  assert.match(read("lib/scheduledsends.ts"), /performSend\(box, s\.mail, s\.owner, \{ actor: ownerActor\(\), via: "scheduled"/);
  // An agent's draft is scheduled only from the owner's composer: the route takes `review`, MCP doesn't.
  assert.match(read("app/api/scheduled/route.ts"), /body\.review/);
  assert.doesNotMatch(read("lib/agent.ts"), /SCHEDULE_ITEM_SQL|scheduleItem/);
});

test("an agent's draft scheduled: decided once, nothing else can take it, off the schedule it waits again", async () => {
  const { pg, run } = await db();
  const owner = "alex@example.com";
  const add = (id: string, status = "pending") =>
    run("insert into pending_sends (id, owner_email, account_email, payload, kind, status, token_id) values ($1, $2, $2, '{}', 'send_request', $3, 'tok')", [id, owner, status]);
  await add("p1");
  const schedule = (id: string, sid: string, who = owner) => run(SCHEDULE_ITEM_SQL, [who, id, JSON.stringify({ scheduled: { id: sid, at: 1 } }), "d1"]);
  // Another owner can't; the owner schedules it once.
  assert.equal((await schedule("p1", "s1", "sam@example.com")).length, 0);
  assert.equal((await schedule("p1", "s1")).length, 1);
  const [row] = await run("select status, result, gmail_draft_id from pending_sends where id = 'p1'");
  assert.deepEqual([row.status, (row.result as { scheduled: { id: string } }).scheduled.id, row.gmail_draft_id], ["scheduled", "s1", "d1"]);
  // While scheduled: no Send, Send back or Discard, no agent send or revision; a new time is fine.
  for (const d of ["send", "return", "discard"] as const) assert.equal((await run(CLAIM_SQL, [owner, "p1", CLAIM_STATUS[d], "page", String(7_200_000), null])).length, 0);
  assert.equal((await run(CLAIM_SQL, [owner, "p1", CLAIM_STATUS.send, "chat", String(7_200_000), null])).length, 0);
  assert.equal((await run(REVISE_SQL, [owner, "p1", "tok", "{}", "[]", null])).length, 0);
  assert.equal((await schedule("p1", "s2")).length, 1);
  // Its time: claimed once to go out; then it can't be unscheduled or claimed again.
  const [c1, c2] = await Promise.all([run(CLAIM_SCHEDULED_SQL, [owner, "p1"]), run(CLAIM_SCHEDULED_SQL, [owner, "p1"])]);
  assert.equal(c1.length + c2.length, 1);
  assert.equal((await run(UNSCHEDULE_ITEM_SQL, [owner, "p1"])).length, 0);
  // Another item taken off the schedule waits for the owner again and can be sent then.
  await add("p2");
  await schedule("p2", "s3");
  const [back] = await run(UNSCHEDULE_ITEM_SQL, [owner, "p2"]);
  assert.deepEqual([back.status, back.result, back.decided_at], ["pending", null, null]);
  assert.equal((await run(CLAIM_SQL, [owner, "p2", CLAIM_STATUS.send, "page", String(7_200_000), null])).length, 1);
  // Finished items can't be scheduled.
  await add("p3", "sent");
  await add("p4", "discarded");
  assert.equal((await schedule("p3", "s4")).length + (await schedule("p4", "s5")).length, 0);
  // The scheduled email names its item, and a stuck one says which item to fail.
  await run(INSERT_SQL, ["s9", owner, owner, "d1", null, Date.now() - 60_000, scheduledIn.mail(mail), "p1"]);
  await run(CLAIM_DUE_SQL, [10, ""]);
  await run("update scheduled_sends set claimed_at = now() - interval '20 minutes' where id = 's9'");
  assert.deepEqual(await run(STUCK_SQL, [scheduledIn.error("look in Sent")]), [{ id: "s9", owner_email: owner, review_id: "p1" }]);
  await pg.close();
});
