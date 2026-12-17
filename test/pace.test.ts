import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_SHARE, GMAIL_UNITS_PER_MINUTE, STUDY_GAP_MS, THREAD_GET_UNITS, gapFor, pacedMap } from "../lib/pace.ts";

test("the study stays within half of a new project's per-user minute", () => {
  assert.equal(STUDY_GAP_MS, 200);
  const unitsPerMinute = (60_000 / STUDY_GAP_MS) * THREAD_GET_UNITS;
  assert.ok(unitsPerMinute <= GMAIL_UNITS_PER_MINUTE * BACKGROUND_SHARE);
  assert.equal(gapFor(5), 100);
  assert.equal(gapFor(10, 15_000, 0.5), 80);
});

test("pacedMap keeps order and spaces every start", async () => {
  let clock = 0;
  const starts: number[] = [];
  const sleep = async (ms: number) => {
    clock += ms;
  };
  const out = await pacedMap(
    [1, 2, 3, 4, 5],
    2,
    200,
    async (n) => {
      starts.push(clock);
      await Promise.resolve();
      return n * 10;
    },
    sleep,
    () => clock,
  );
  assert.deepEqual(out, [10, 20, 30, 40, 50]);
  assert.equal(starts.length, 5);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 200, `start ${i} came ${starts[i] - starts[i - 1]} ms after the one before`);
});

test("pacedMap with nothing to do, and with a failing call", async () => {
  assert.deepEqual(await pacedMap([], 4, 200, async () => 1), []);
  await assert.rejects(pacedMap([1], 1, 0, async () => Promise.reject(new Error("no"))), /no/);
});
