// Alex's row swipes are locked (2026-10-27): left = Done, right = Unsubscribe. The iPhone app's
// build runs the same check (ios/project.yml); this keeps `npm test` honest too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

test("iPhone app keeps swipe left = Done and swipe right = Unsubscribe", { skip: !existsSync("ios/scripts/check-swipes.sh") }, () => {
  assert.doesNotThrow(() => execFileSync("bash", ["ios/scripts/check-swipes.sh"], { stdio: "pipe" }));
});
