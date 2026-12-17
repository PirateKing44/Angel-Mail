import { test } from "node:test";
import assert from "node:assert/strict";
import { autoLabel } from "../lib/labels.ts";

test("Gmail's category tabs become chips", () => {
  assert.equal(autoLabel(["INBOX", "CATEGORY_PROMOTIONS"], true), "marketing");
  assert.equal(autoLabel(["INBOX", "CATEGORY_SOCIAL"], false), "social");
  assert.equal(autoLabel(["INBOX", "CATEGORY_FORUMS"], true), "forums");
});

test("mailing-list mail outside those tabs is news", () => {
  assert.equal(autoLabel(["INBOX", "CATEGORY_UPDATES"], true), "news");
  assert.equal(autoLabel(["INBOX", "CATEGORY_PERSONAL"], false), undefined);
});

test("a conversation you only sent gets no chip", () => {
  assert.equal(autoLabel(["SENT"], true), undefined);
});
