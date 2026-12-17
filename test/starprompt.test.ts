import { test } from "node:test";
import assert from "node:assert/strict";
import { answered, ASK_AGAIN, starGiven, starPreview, cleanRepo, counted, DEFAULT_STAR_REPO, dueToAsk, FIRST_ASK, NEW_STAR_STATE, readStarState, starRepo, starsText, type StarState } from "../lib/starprompt.ts";

const after = (n: number, s: StarState = NEW_STAR_STATE) => {
  for (let i = 0; i < n; i++) s = counted(s);
  return s;
};

test("asks after the fifth thing done, not before", () => {
  assert.equal(dueToAsk(after(FIRST_ASK - 1)), false);
  assert.equal(dueToAsk(after(FIRST_ASK)), true);
  assert.equal(dueToAsk(after(FIRST_ASK + 3)), true); // still due if the card couldn't show yet
});

test("Not now asks once more, 50 things later; the second Not now ends it", () => {
  let s = answered(after(FIRST_ASK), "later");
  assert.equal(dueToAsk(s), false);
  assert.equal(dueToAsk(after(ASK_AGAIN - 1, s)), false);
  s = after(ASK_AGAIN, s);
  assert.equal(dueToAsk(s), true);
  s = answered(s, "later");
  assert.equal(s.over, true);
  assert.equal(dueToAsk(after(1000, s)), false);
});

test("a star ends it", () => {
  const s = answered(after(FIRST_ASK), "star");
  assert.equal(s.over, true);
  assert.equal(dueToAsk(after(500, s)), false);
});

test("what localStorage holds is read safely", () => {
  assert.deepEqual(readStarState(null), NEW_STAR_STATE);
  assert.deepEqual(readStarState("{not json"), NEW_STAR_STATE);
  assert.deepEqual(readStarState('"text"'), NEW_STAR_STATE);
  assert.deepEqual(readStarState('{"count":-3,"asks":1.5,"next":0,"over":"yes"}'), NEW_STAR_STATE);
  const s = { count: 12, asks: 1, next: 55, over: false, starred: false };
  assert.deepEqual(readStarState(JSON.stringify(s)), s);
  // Saved before the panel box: not starred.
  assert.equal(readStarState('{"count":12,"asks":2,"next":55,"over":true}').starred, false);
});

test("the panel box stays after Not now and goes once starred", () => {
  let s = answered(after(FIRST_ASK), "later");
  s = answered(after(ASK_AGAIN, s), "later");
  assert.equal(s.over, true);
  assert.equal(s.starred, false); // the card is done asking; the box is still there
  assert.equal(answered(after(FIRST_ASK), "star").starred, true);
  const given = starGiven(after(2));
  assert.equal(given.starred, true);
  assert.equal(dueToAsk(after(100, given)), false); // a star from the box ends the card too
});

test("the repository: owner/name or its address, off, or this project's own", () => {
  assert.equal(starRepo({}), DEFAULT_STAR_REPO);
  assert.equal(starRepo({ STAR_REPO: "acme/mail" }), "acme/mail");
  assert.equal(starRepo({ STAR_REPO: "https://github.com/acme/mail/" }), "acme/mail");
  assert.equal(starRepo({ STAR_REPO: "off" }), null);
  assert.equal(starRepo({ STAR_REPO: "OFF" }), null);
  assert.equal(starRepo({ STAR_REPO: "../../evil" }), DEFAULT_STAR_REPO);
  assert.equal(cleanRepo("acme/mail?x=1"), null);
  assert.equal(cleanRepo("acme/.."), null);
  assert.equal(cleanRepo("-acme/mail"), null);
  assert.equal(cleanRepo("https://evil.com/acme/mail"), null);
  assert.equal(cleanRepo(42), null);
});

test("star counts read short", () => {
  assert.equal(starsText(0), "0");
  assert.equal(starsText(999), "999");
  assert.equal(starsText(1000), "1k");
  assert.equal(starsText(1250), "1.2k");
  assert.equal(starsText(12_900), "12k");
  assert.equal(starsText(2_340_000), "2.3M");
  assert.equal(starsText(-1), "");
});

test("STAR_PREVIEW shows the ask before the repository is public, never in a public demo", () => {
  assert.equal(starPreview({}), false);
  assert.equal(starPreview({ STAR_PREVIEW: "1" }), true);
  assert.equal(starPreview({ STAR_PREVIEW: "on" }), true);
  assert.equal(starPreview({ STAR_PREVIEW: "0" }), false);
  assert.equal(starPreview({ STAR_PREVIEW: "1", DEMO_PUBLIC: "1" }), false);
});
