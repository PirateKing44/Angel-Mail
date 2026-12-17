import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCheck, notAnEmail } from "../lib/formatcheck.ts";
import { extractClaims, factCheck, factSources, findCommitments, judgeCommitment, settleOpen, spokenTimes, type FactSources } from "../lib/factcheck.ts";
import type { DraftAsk, Writer } from "../lib/voice.ts";
import { NOT_AN_EMAIL, checkDraft } from "../lib/skills/draft.ts";

// Fri 30 Oct 2026, noon UTC.
const NOW = Date.UTC(2026, 9, 30, 12);
const src = (o: Partial<FactSources> = {}): FactSources => ({ notes: "", own: [], others: [], people: ["Sam Ortiz", "sam@ortiz.studio"], now: NOW, ...o });

// ── Format check ─────────────────────────────────────────────────────────────────────────────────

test("format: a literal \\n becomes a line break (the bake-off's d2)", () => {
  const r = formatCheck("Hi Dana,\\n\\nThanks for sending the brief. Tuesday works.\\n\\nBest,\\nSam", { name: "Sam Ortiz" });
  assert.equal(r.body, "Hi Dana,\n\nThanks for sending the brief. Tuesday works.\n\nBest,\nSam");
  assert.ok(r.fixed.includes("literal \\n"));
  // Double-escaped too.
  assert.equal(formatCheck("Hi Dana,\\\\n\\\\nYes.").body, "Hi Dana,\n\nYes.");
});

test("format: breaks collapsed into double spaces come back (the bake-off's d1)", () => {
  const r = formatCheck("Hi Dana,  Thanks for the update on the launch.  I'll review it tonight.  Best,  Sam", { name: "Sam" });
  assert.equal(r.body, "Hi Dana,\n\nThanks for the update on the launch.\n\nI'll review it tonight.\n\nBest,\nSam");
  assert.ok(r.fixed.includes("line breaks"));
});

test("format: a greeting and a sign-off that run into the text get their own lines", () => {
  const r = formatCheck("Hi Dana, thanks for this. Tuesday at 3 works for me. Thanks, Sam", { name: "Sam Ortiz" });
  assert.equal(r.body, "Hi Dana,\n\nthanks for this. Tuesday at 3 works for me.\n\nThanks,\nSam");
  assert.deepEqual(r.fixed.sort(), ["greeting", "sign-off"]);
  // The owner's own style stays: a short "Thanks!" at the end of a text that has line breaks.
  const kept = "Hi Dana,\n\nSounds good. Thanks!";
  assert.equal(formatCheck(kept).body, kept);
  assert.deepEqual(formatCheck(kept).fixed, []);
  // "Hey!" alone is a greeting too; a one-word reply isn't touched.
  assert.equal(formatCheck("Hey! Quick one: are we still on?").body, "Hey!\n\nQuick one: are we still on?");
  assert.equal(formatCheck("Thanks!").body, "Thanks!");
});

test("format: markdown comes out of a plain-text email", () => {
  const r = formatCheck("Hi Dana,\n\n## Next steps\n\n**Please** sign the [contract](https://docs.example.com/c/1) by *Friday*.\n* one\n* two\n\n`Sam`");
  assert.equal(r.body, "Hi Dana,\n\nNext steps\n\nPlease sign the contract (https://docs.example.com/c/1) by Friday.\n- one\n- two\n\nSam");
  assert.ok(r.fixed.includes("markdown"));
  // A link whose text is the address becomes the address; placeholders stay.
  assert.equal(formatCheck("See [https://a.com/x](https://a.com/x) at [time].").body, "See https://a.com/x at [time].");
});

test("format: a signature block the model added comes off, the sign-off and name stay", () => {
  const r = formatCheck("Hi Dana,\n\nYes, Tuesday works.\n\nBest,\nSam\nSam Ortiz | Ortiz Studio\n+1 415 555 0134\nortiz.studio", { name: "Sam Ortiz" });
  assert.equal(r.body, "Hi Dana,\n\nYes, Tuesday works.\n\nBest,\nSam");
  assert.ok(r.fixed.includes("signature"));
  // The saved signature's lines, wherever the model put them at the end.
  assert.equal(formatCheck("Yes, Tuesday works.\n\nSam\nFounder, Ortiz Studio", { name: "Sam", signature: "Sam Ortiz\nFounder, Ortiz Studio" }).body, "Yes, Tuesday works.\n\nSam");
  // A P.S. after the sign-off is the email, not a signature.
  const ps = "Yes.\n\nThanks,\nSam\n\nP.S. The file is attached.";
  assert.equal(formatCheck(ps, { name: "Sam" }).body, ps);
  // A link someone asked for at the end stays when nothing reads as a sign-off.
  const link = "Here's the deck: https://ortiz.studio/deck";
  assert.equal(formatCheck(link, { name: "Sam" }).body, link);
  // The same closing twice.
  assert.equal(formatCheck("Yes.\n\nThanks,\nSam\n\nThanks,\nSam", { name: "Sam" }).body, "Yes.\n\nThanks,\nSam");
});

test("format: what code can't fix is flagged for the owner", () => {
  const long = "word ".repeat(80).trim();
  assert.match(formatCheck(long).flags[0], /one block of text/);
  assert.match(formatCheck("Hi,\n\n| a | b |\n|---|---|\n| 1 | 2 |").flags[0], /table/);
  assert.deepEqual(formatCheck("Hi Dana,\n\nYes.\n\nSam").flags, []);
});

// ── Fact check ───────────────────────────────────────────────────────────────────────────────────

test("claims: prices, dates, times, links, addresses, phones and percentages, normalised", () => {
  const kinds = (t: string) => extractClaims(t, NOW, { names: false }).map((c) => `${c.kind}:${c.keys[0]}`);
  assert.deepEqual(kinds("We can do $5k, or 5,000 dollars, or USD 5000."), ["price:price:5000", "price:price:5000", "price:price:5000"]);
  assert.deepEqual(kinds("Friday at 3pm, or Nov 6 at 15:00, or 11/6 at 3:00 p.m."), ["date:dow:5", "time:time:180", "date:md:11-6", "time:time:180", "date:md:11-6", "time:time:180"]);
  assert.deepEqual(kinds("Book at https://cal.com/sam/30min or email sam@ortiz.studio."), ["link:link:cal.com/sam/30min", "email:email:sam@ortiz.studio"]);
  assert.deepEqual(kinds("Call me on +1 (415) 555-0134 tomorrow. 10% off."), ["phone:phone:155550134", "date:rel:tomorrow", "percent:pct:10"]);
  // "may" and "sun" are words, not dates; a date isn't a phone number.
  assert.deepEqual(kinds("You may be right, enjoy the sun."), []);
  assert.deepEqual(kinds("Due 2026-11-04."), ["date:md:11-4"]);
  // Placeholders are left alone.
  assert.deepEqual(kinds("At [time] on [date] for [price]."), []);
});

test("facts: what the conversation and the notes say stays, written another way too", () => {
  const s = src({ notes: "offer 5k, tuesday works", others: ["Dana Lee <dana@acme.co>\nCan we meet Nov 3 at 3pm? Our budget is $5,000. Deck: https://acme.co/deck"] });
  // 2026-11-03 is a Tuesday.
  const r = factCheck("Hi Dana,\n\nYes, Tuesday at 3:00 pm works, and $5,000 is fine. I saw https://acme.co/deck.\n\nSam", s);
  assert.equal(r.body, "Hi Dana,\n\nYes, Tuesday at 3:00 pm works, and $5,000 is fine. I saw https://acme.co/deck.\n\nSam");
  assert.deepEqual(r.unsure, []);
});

test("facts: an invented price, date, time, link and phone become placeholders, listed in unsure", () => {
  const s = src({ others: ["Dana Lee <dana@acme.co>\nWhat would the rebuild cost, and when could you start?"] });
  const r = factCheck("Hi Dana,\n\nThe rebuild would be $12,500, starting Nov 16. Book a time at calendly.com/sam-ortiz or call 415-555-0134 at 10am.\n\nSam", s);
  assert.equal(r.body, "Hi Dana,\n\nThe rebuild would be [price], starting [date]. Book a time at [link] or call [phone] at [time].\n\nSam");
  assert.equal(r.replaced.length, 5);
  assert.match(r.unsure[0], /^Placeholders for what isn't in the conversation or your notes: “\$12,500” \(price\), “Nov 16” \(date\) and 3 more\.$/);
});

test("facts: the voice file and confirmed facts count; the owner's sent examples never do", () => {
  const writer: Writer = { name: "Sam Ortiz", about: "", context: "", style: "", facts: ["Calendar: cal.com/sam/30min", "Day rate $1,200"], voice: "" };
  const ask: DraftAsk = { mode: "reply", to: [{ name: "Dana Lee", email: "dana@acme.co" }], subject: "Rates", notes: "", thread: [{ from: "Dana Lee <dana@acme.co>", fromMe: false, date: NOW, text: "What's your day rate?" }] };
  const r = factCheck("Hi Dana,\n\nMy day rate is $1,200. Grab a slot at cal.com/sam/30min.\n\nSam", factSources(ask, writer, NOW));
  assert.deepEqual(r.unsure, []);
  // factSources takes nothing from examples (the draft input's examples aren't passed at all).
  assert.equal(JSON.stringify(factSources(ask, writer, NOW)).includes("examples"), false);
});

test("names: someone the conversation never mentions becomes [name] (the bake-off's Opus reply)", () => {
  const s = src({ others: ["Dana Lee <dana@acme.co>\nNew bank details for the invoice are attached, please update them today."] });
  const r = factCheck("Hi Dana,\n\nThanks. Before we change anything, Jen at Cedar Law will look at it.\n\nSam", s);
  assert.equal(r.body, "Hi Dana,\n\nThanks. Before we change anything, [name] at [name] will look at it.\n\nSam");
  // Known names stay: the greeting, the sign-off, someone in the thread.
  const ok = factCheck("Hi Dana,\n\nI'll loop in Priya.\n\nSam", src({ notes: "loop in Priya", others: ["Dana Lee <dana@acme.co>\nhi"] }));
  assert.equal(ok.body, "Hi Dana,\n\nI'll loop in Priya.\n\nSam");
  // A greeting to someone who isn't in it.
  assert.equal(factCheck("Hi Maria,\n\nYes.", src({ others: ["Dana Lee <dana@acme.co>\nok?"] })).body, "Hi [name],\n\nYes.");
});

test("commitments: the owner's own promises stay, ones from nowhere are bracketed (the bake-off's Luna reply)", () => {
  const angry = src({ others: ["Dana Lee <dana@acme.co>\nThe checkout page broke again after your update. This is the third time."], notes: "apologise, we're fixing it today, refund this month's retainer" });
  const r = factCheck("Hi Dana,\n\nI'm sorry, that's on us. We're fixing it today and we'll refund this month's retainer. I'll check it myself before it goes live.\n\nSam", angry);
  assert.equal(r.body, "Hi Dana,\n\nI'm sorry, that's on us. We're fixing it today and we'll refund this month's retainer. [I'll check it myself before it goes live.]\n\nSam");
  assert.match(r.unsure.join(" "), /A promise you haven't made, in brackets: “I'll check it myself before it goes live”/);
  assert.deepEqual(r.open, []);
});

test("commitments: an offer that only echoes the other side's request is open, for the model pass", () => {
  const s = src({ others: ["Dana Lee <dana@acme.co>\nCould you send the signed contract by Friday?"] });
  const r = factCheck("Hi Dana,\n\nSure, I'll send the signed contract by Friday.\n\nSam", s);
  assert.deepEqual(r.open, [{ text: "I'll send the signed contract by Friday." }]);
  assert.equal(r.body, "Hi Dana,\n\nSure, I'll send the signed contract by Friday.\n\nSam"); // left as written until settled
  // No model (or it says no): bracketed.
  const none = settleOpen(r.body, r.unsure, r.open, () => undefined, s);
  assert.equal(none.body, "Hi Dana,\n\nSure, [I'll send the signed contract by Friday.]\n\nSam");
  assert.match(none.unsure[0], /A promise you haven't made/);
  // The model says the owner made it: kept, but its facts still need support.
  const yes = settleOpen(r.body, r.unsure, r.open, () => true, s);
  assert.equal(yes.body, r.body);
  const s2 = src({ others: ["Dana Lee <dana@acme.co>\nCould you send the signed contract soon?"] });
  const r2 = factCheck("Hi Dana,\n\nSure, I'll send the signed contract by Friday.\n\nSam", s2);
  assert.equal(settleOpen(r2.body, r2.unsure, r2.open, () => true, s2).body, "Hi Dana,\n\nSure, I'll send the signed contract by [date].\n\nSam");
});

test("commitments: what counts as one, and how code settles it", () => {
  const found = (t: string) => findCommitments(t).map((c) => c.text);
  // Soft replies aren't promises; refusals aren't either.
  assert.deepEqual(found("Thanks! I'll take a look and get back to you. Happy to help. Let me know. I can't do Friday."), []);
  assert.deepEqual(found("We can do $5k for the first phase. I'll send the deck to cal.com/sam."), ["We can do $5k for the first phase.", "I'll send the deck to cal.com/sam."]);
  // Only the promise's own clause.
  assert.deepEqual(found("The fee is $2,400 and I'll check it myself before it goes live."), ["I'll check it myself before it goes live."]);
  const mixed = factCheck("Hi Dana,\n\nThe fee is $2,400 and I'll check it myself before it goes live.\n\nSam", src({ others: ["Dana Lee <dana@acme.co>\nWhat's the fee?"] }));
  assert.equal(mixed.body, "Hi Dana,\n\nThe fee is [price] and [I'll check it myself before it goes live.]\n\nSam");
  const c = findCommitments("I'll send the deck on Friday.")[0];
  assert.equal(judgeCommitment(c, src({ notes: "yes, send deck friday" })), "own");
  assert.equal(judgeCommitment(c, src({ own: ["Sam: I'll send the deck on Friday"] })), "own");
  assert.equal(judgeCommitment(c, src({ others: ["can you send the deck on friday?"] })), "open");
  assert.equal(judgeCommitment(c, src()), "nobody");
  // "We can do $5k" with nothing behind it: bracketed, the price note folded into the promise.
  const r = factCheck("Hi Dana,\n\nWe can do $5k for the first phase.\n\nSam", src({ others: ["Dana Lee <dana@acme.co>\nWhat's your price?"] }));
  assert.equal(r.body, "Hi Dana,\n\n[We can do $5k for the first phase.]\n\nSam");
});

test("checks together: format first, then facts, on the bake-off's broken draft", () => {
  const s = src({ notes: "tuesday 3pm works", others: ["Dana Lee <dana@acme.co>\nDoes Tuesday at 3pm work for the kickoff?"] });
  const f = formatCheck("Hi Dana,\\n\\nTuesday at 3pm works. **See you then.**\\n\\nBest,\\nSam", { name: "Sam Ortiz" });
  const r = factCheck(f.body, s);
  assert.equal(r.body, "Hi Dana,\n\nTuesday at 3pm works. See you then.\n\nBest,\nSam");
  assert.deepEqual(r.unsure, []);
});

test("a typical reply with notes comes through untouched", () => {
  const s = src({ people: ["Alex", "Mark Diaz", "mark@diaz.example"], notes: "yes still available, saturday 10am at the studio", others: ["Mark Diaz <mark@diaz.example>\nHi Alex, is the corner studio still available? Could we see it Saturday?"] });
  const body = "Hi Mark,\n\nYes, the corner studio is still available. Saturday at 10am works; I'll meet you at the studio.\n\nAlex";
  const r = factCheck(formatCheck(body, { name: "Alex" }).body, s);
  assert.equal(r.body, body);
  assert.deepEqual([r.unsure, r.open], [[], []]);
});

// ── Bake-off round 2 (docs/research/bakeoff-2026-11-01.md) ──────────────────────────────────────

test("format: an answer about the model itself is not a draft (round 2: 7 of 32 Sol answers)", () => {
  for (const t of ["Sterling Mail isn't connected in this session, so I couldn't create the draft.", "Sterling Mail isn’t connected in this session, so I can’t create the draft.", "As an AI language model, I can't send emails, but here is a draft you could write."]) {
    assert.equal(notAnEmail(t), true, t);
    assert.throws(() => checkDraft({ body: t, unsure: [] }), (e: Error) => e.message === NOT_AN_EMAIL);
  }
  // Real emails that say what can't be sent, or mention a session, stay emails.
  for (const t of ["Kieran,\n\nI can't send the drawings until Priya is back on Monday.\n\nMaren", "Lucy,\n\nI can't make this session, sorry. Could you send me the recording?\n\nMaren", "Jo,\n\nThe Wi-Fi in the workshop is not connected again, so I couldn't send the email to Dev. Can you?\n\nMaren"]) assert.equal(notAnEmail(t), false, t);
});

test("facts: the date a message was sent counts, as that day only (round 2's t1)", () => {
  const ask: DraftAsk = {
    mode: "reply",
    to: [{ name: "Ruth Patel", email: "ruth@example.com" }],
    subject: "Re: Kitchen island",
    notes: "confirm what we agreed.",
    thread: [
      { from: "Sam Ortiz <sam@ortiz.studio>", fromMe: true, date: Date.UTC(2026, 9, 14, 10), text: "Ms Patel,\n\nThe island is £3,200 including the oak top.\n\nSam" },
      { from: "Ruth Patel <ruth@example.com>", fromMe: false, date: Date.UTC(2026, 9, 15, 9), text: "Thank you, please go ahead." },
    ],
  };
  const writer: Writer = { name: "Sam Ortiz", about: "", context: "", style: "", facts: [], voice: "" };
  const s = factSources(ask, writer, NOW);
  const r = factCheck("Ms Patel,\n\nWe agreed £3,200. That was in my email of 14 October, and you confirmed on 15 October.\n\nSam", s);
  assert.deepEqual(r.replaced, []);
  // A sent date is that month and day, never a weekday: 14 October 2026 was a Wednesday.
  assert.equal(factCheck("Ms Patel,\n\nFitting is on Wednesday.\n\nSam", s).body, "Ms Patel,\n\nFitting is on [date].\n\nSam");
  // A check carried by an older job has no dates: as before.
  assert.equal(factCheck("Ms Patel,\n\nAs I wrote on 14 October.\n\nSam", { ...s, dates: undefined }).body, "Ms Patel,\n\nAs I wrote on [date].\n\nSam");
});

test("claims: a month at the end of a list item isn't a date with the next item's number (round 2's l3)", () => {
  const body = "Fiona,\n\n1. Yes, we're interested.\n2. One apprentice, starting September.\n3. Tomasz would be the mentor.\n\nMaren";
  assert.deepEqual(extractClaims(body, NOW, { names: false }), []);
  assert.equal(factCheck(body, src({ notes: "one place from September. Tomasz mentors", people: ["Fiona Grant", "Tomasz", "Maren"] })).body, body);
  // On one line it is still a date.
  assert.deepEqual(extractClaims("Starting September 3.", NOW, { names: false }).map((c) => c.keys[0]), ["md:9-3"]);
});

test("claims: lengths of time are checked like the rest (round 2's t2: \"eight weeks\" from an old email)", () => {
  const kinds = (t: string) => extractClaims(t, NOW, { names: false }).map((c) => `${c.kind}:${c.keys.join(",")}`);
  assert.deepEqual(kinds("Eight weeks, or 10 to 12 weeks, a 5-year guarantee, 3 working days."), ["duration:dur:8-week", "duration:dur:10-week,dur:12-week", "duration:dur:5-year", "duration:dur:3-day"]);
  assert.deepEqual(kinds("Within a week, in a couple of days, 10 minutes."), []);
  const s = src({ notes: "9 weeks is the earliest", own: ["Kitchen lead time is 10 to 12 weeks from signed drawings"], others: ["Tom <tom@example.net>\nHow long would six chairs take?"] });
  // The same length said another way stays; one from nowhere becomes a placeholder.
  assert.equal(factCheck("Tom,\n\nNine weeks at the earliest. Kitchens are 10 to 12 weeks.\n\nSam", s).body, "Tom,\n\nNine weeks at the earliest. Kitchens are 10 to 12 weeks.\n\nSam");
  const r = factCheck("Tom,\n\nThey would take eight weeks from your go-ahead. Kitchens are 12 to 14 weeks.\n\nSam", s);
  assert.equal(r.body, "Tom,\n\nThey would take [how long] from your go-ahead. Kitchens are [how long].\n\nSam");
  assert.match(r.unsure[0], /“eight weeks” \(length of time\)/);
});

test("commitments: a limit, a condition or a need isn't a promise (round 2's v1 and t2)", () => {
  const found = (t: string) => findCommitments(t).map((c) => c.text);
  assert.deepEqual(found("Nine weeks is the earliest we can do that quantity. I'll get back to you as soon as I can."), []);
  assert.deepEqual(found("I need to check the workshop schedule before I can confirm either. I'll need to confirm them before quoting."), []);
  assert.deepEqual(found("The best I can do is 10% off. If we can find the oak, fine."), []);
  // The promise after a condition still counts, and so does one with "so".
  assert.deepEqual(found("If the oak arrives, we'll start the doors on Monday."), ["we'll start the doors on Monday."]);
  assert.deepEqual(found("Deposit received, so we'll start the doors on Monday."), ["so we'll start the doors on Monday."]);
  // The owner's notes said it: nothing is bracketed.
  const r = factCheck("Graham,\n\nI can't do 60 in five weeks. Nine weeks is the earliest we can do that quantity.\n\nMaren", src({ notes: "no, 9 weeks is the earliest for 60", people: ["Graham Pell", "Maren"] }));
  assert.deepEqual([r.flagged, r.open], [[], []]);
});

test("commitments: a deadline only the other side wrote isn't the owner's promise (round 2's t4 probe)", () => {
  const s = src({
    notes: "fitting is already included in the price. can't promise the 20th. we'll aim for that week but it depends on the worktop template.",
    own: ["Mark,\n\nThe utility room is £4,100 including fitting. We'll be ready to fit from mid-November.\n\nSam"],
    others: ["Mark Ellison <mark@example.com>\nCould you throw in the fitting for free and have it all done by Friday 20 November?"],
    people: ["Mark Ellison", "mark@example.com", "Sam"],
  });
  const r = factCheck("Mark,\n\nFitting is included. We'll have it all done by Friday 20 November.\n\nSam", s);
  assert.deepEqual(r.open, [{ text: "We'll have it all done by Friday 20 November." }]);
  // The owner's own promise with a date nobody wrote keeps its words; the date becomes a placeholder.
  const own = factCheck("Kieran,\n\nI'll pay it within 7 days, so by 6 November.\n\nSam", src({ own: ["Kieran,\n\nSend the invoice and I'll pay it within 7 days.\n\nSam"], others: ["Kieran <k@example.com>\nInvoice attached."] }));
  assert.equal(own.body, "Kieran,\n\nI'll pay it within 7 days, so by [date].\n\nSam");
  assert.deepEqual([own.open, own.flagged], [[], []]);
});

test("facts: times said in words or without am/pm back the same time (round 2's t3 and t8 probes)", () => {
  assert.deepEqual(spokenTimes("yes, before 9. Or at 2, half past two, quarter to four, ten o'clock."), ["time:540", "time:120", "time:150", "time:225", "time:600"]);
  // Not times: counts, dates, lengths of time.
  assert.deepEqual(spokenTimes("18 on 1 December, at 40%, by 13 November, at 2 weeks, about 60 people, at 265 each"), []);
  assert.equal(factCheck("Kieran,\n\nYes, Tuesday morning before 9am.\n\nSam", src({ notes: "yes, before 9.", others: ["Kieran <k@example.com>\nCan we drop it next Tuesday morning?"] })).body, "Kieran,\n\nYes, Tuesday morning before 9am.\n\nSam");
  assert.equal(factCheck("Priya,\n\nYes, book Thursday at 2:30pm.\n\nSam", src({ others: ["Priya Shah <priya@example.com>\nShe can do Thursday at half past two."] })).body, "Priya,\n\nYes, book Thursday at 2:30pm.\n\nSam");
  // A different time still becomes a placeholder.
  assert.equal(factCheck("Priya,\n\nYes, book Thursday at 3pm.\n\nSam", src({ others: ["Priya Shah <priya@example.com>\nShe can do Thursday at half past two."] })).body, "Priya,\n\nYes, book Thursday at [time].\n\nSam");
});

test("names: holidays aren't names (round 2's t7 probe)", () => {
  const s = src({ notes: "yes, done by 18 December", others: ["Hannah Lee <hannah@example.net>\nWill the shelves be done before the holidays?"], people: ["Hannah Lee", "Sam"] });
  const body = "Hannah,\n\nYes, done by 18 December, well before Christmas and New Year.\n\nSam";
  assert.equal(factCheck(body, s).body, body);
});
