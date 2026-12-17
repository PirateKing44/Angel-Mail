import { test } from "node:test";
import assert from "node:assert/strict";
import { planUnsubscribe, type Control } from "../lib/unsubplan.ts";

let n = 0;
const c = (p: Partial<Control>): Control => ({ i: n++, tag: "button", type: "submit", text: "", name: "", form: 0, required: false, checked: false, filled: false, ...p });

test("presses the sender's unsubscribe button, not the resubscribe or sign-in ones", () => {
  const ctl = [c({ tag: "a", type: "", text: "sign in", form: -1 }), c({ text: "keep me subscribed" }), c({ text: "unsubscribe" })];
  const p = planUnsubscribe(ctl, "Are you sure?");
  assert.equal(p.kind, "click");
  assert.equal(p.kind === "click" && p.target, ctl[2].i);
});

test("prefers 'unsubscribe from all' and fills only the inbox's address", () => {
  const ctl = [
    c({ tag: "input", type: "email", name: "email", required: true }),
    c({ text: "unsubscribe from this list" }),
    c({ text: "unsubscribe from all" }),
  ];
  const p = planUnsubscribe(ctl, "");
  assert.deepEqual(p, { kind: "click", target: ctl[2].i, label: "unsubscribe from all", fill: [ctl[0].i], check: [] });
});

test("a preferences page: tick 'unsubscribe from all', then save", () => {
  const ctl = [
    c({ tag: "input", type: "checkbox", text: "weekly newsletter", checked: true }),
    c({ tag: "input", type: "checkbox", text: "unsubscribe from all emails" }),
    c({ text: "save preferences" }),
  ];
  const p = planUnsubscribe(ctl, "Email preferences");
  assert.deepEqual(p, { kind: "click", target: ctl[2].i, label: "save preferences", fill: [], check: [ctl[1].i] });
  // Without an "all" box, "save" is not pressed.
  assert.equal(planUnsubscribe([ctl[0], ctl[2]], "Email preferences").kind, "nothing");
});

test("confirm buttons count, subscription and payment buttons never do", () => {
  assert.equal(planUnsubscribe([c({ text: "confirm" })], "").kind, "click");
  assert.equal(planUnsubscribe([c({ text: "yes, unsubscribe me" })], "").kind, "click");
  assert.equal(planUnsubscribe([c({ text: "confirm subscription" }), c({ text: "resubscribe" }), c({ text: "pay now" })], "").kind, "nothing");
});

test("sign-in walls, payment, CAPTCHAs and other personal details are refused", () => {
  assert.deepEqual(planUnsubscribe([c({ tag: "input", type: "password" }), c({ text: "unsubscribe" })], ""), { kind: "blocked", reason: "The page wants a sign-in." });
  assert.deepEqual(planUnsubscribe([c({ tag: "a", type: "", text: "log in", form: -1 })], "Log in to manage your email settings"), { kind: "blocked", reason: "The page wants a sign-in." });
  assert.equal(planUnsubscribe([c({ tag: "input", type: "text", name: "cc-number" }), c({ text: "unsubscribe" })], "").kind, "blocked");
  assert.equal(planUnsubscribe([c({ text: "unsubscribe" })], "Please verify you are human").kind, "blocked");
  // PitchBook: reCAPTCHA in an iframe, a "Log in" link in the header. The reason is the CAPTCHA.
  assert.deepEqual(planUnsubscribe([c({ tag: "a", type: "", text: "log in", form: -1 }), c({ text: "continue" })], "Manage subscriptions. To continue, please verify that you are not a robot"), { kind: "blocked", reason: "The page has a CAPTCHA." });
  assert.deepEqual(planUnsubscribe([c({ tag: "input", type: "tel", name: "phone", required: true }), c({ text: "unsubscribe" })], ""), { kind: "blocked", reason: "The page asks for a phone number." });
  // An optional field is left alone.
  assert.equal(planUnsubscribe([c({ tag: "input", type: "text", name: "first_name" }), c({ text: "unsubscribe" })], "").kind, "click");
});

test("a required 'why are you leaving' question gets the plain answer", () => {
  const ctl = [
    c({ tag: "input", type: "radio", name: "reason", text: "the emails are spam", required: true }),
    c({ tag: "input", type: "radio", name: "reason", text: "i no longer want these emails", required: true }),
    c({ text: "unsubscribe" }),
  ];
  const p = planUnsubscribe(ctl, "");
  assert.equal(p.kind === "click" && p.check[0], ctl[1].i);
  assert.equal(planUnsubscribe([ctl[0], ctl[2]], "").kind, "blocked");
});

test("fields in another form are not touched", () => {
  const ctl = [c({ tag: "input", type: "email", name: "newsletter-email", form: 1 }), c({ text: "sign up", form: 1 }), c({ text: "unsubscribe", form: 0 })];
  const p = planUnsubscribe(ctl, "");
  assert.deepEqual(p, { kind: "click", target: ctl[2].i, label: "unsubscribe", fill: [], check: [] });
});
