import { test } from "node:test";
import assert from "node:assert/strict";
import { clampPanel, savedPanel, PANEL_DEFAULT, PANEL_MIN, PANEL_MAX, MAIN_MIN } from "../lib/panelwidth.ts";

test("clampPanel keeps the panel between its limits", () => {
  assert.equal(clampPanel(100), PANEL_MIN);
  assert.equal(clampPanel(5000), PANEL_MAX);
  assert.equal(clampPanel(400.6), 401);
  assert.equal(clampPanel(NaN), PANEL_DEFAULT);
});

test("clampPanel leaves the middle column room", () => {
  // 900 px left for the middle column and panel: the panel stops at 900 - MAIN_MIN.
  assert.equal(clampPanel(700, 900), 900 - MAIN_MIN);
  // A narrow window never pushes it below the minimum.
  assert.equal(clampPanel(500, 500), PANEL_MIN);
  assert.equal(clampPanel(300, 2000), 300);
});

test("savedPanel reads localStorage values", () => {
  assert.equal(savedPanel(null), PANEL_DEFAULT);
  assert.equal(savedPanel(""), PANEL_DEFAULT);
  assert.equal(savedPanel("abc"), PANEL_DEFAULT);
  assert.equal(savedPanel("410"), 410);
  assert.equal(savedPanel("9999"), PANEL_MAX);
});
