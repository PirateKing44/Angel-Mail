import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bodyUnsubscribeLinks, canUnsubscribe, parseListUnsubscribe, readUnsubPage } from "../lib/unsubparse.ts";

test("one-click and mailto from List-Unsubscribe", () => {
  const r = parseListUnsubscribe(
    "<mailto:unsub-abc@lists.example.com?subject=unsubscribe%20me>, <https://example.com/u/abc?x=1>",
    "List-Unsubscribe=One-Click",
  );
  assert.equal(r.oneClick, "https://example.com/u/abc?x=1");
  assert.deepEqual(r.mailto, { to: "unsub-abc@lists.example.com", subject: "unsubscribe me", body: "unsubscribe" });
  assert.deepEqual(r.https, ["https://example.com/u/abc?x=1"]);
});

test("no one-click without the Post header, and http is never used", () => {
  const r = parseListUnsubscribe("<http://insecure.example.com/u>, <https://example.com/u>", "");
  assert.equal(r.oneClick, "");
  assert.deepEqual(r.https, ["https://example.com/u"]);
  assert.equal(r.mailto, null);
  assert.equal(parseListUnsubscribe("", "List-Unsubscribe=One-Click").oneClick, "");
});

test("body links: unsubscribe text first, https only", () => {
  const html = `
    <a href="https://shop.example.com/sale">Shop the sale</a>
    <a href="https://mail.example.com/prefs">Email preferences</a>
    <a href="http://old.example.com/unsubscribe">Unsubscribe</a>
    <a href="https://mail.example.com/u?id=1&amp;t=2"><span>Unsubscribe</span></a>
    <a href='https://mail.example.com/optout'>opt-out</a>`;
  assert.deepEqual(bodyUnsubscribeLinks(html), ["https://mail.example.com/u?id=1&t=2", "https://mail.example.com/optout", "https://mail.example.com/prefs"]);
});

test("reading the page after opening the link", () => {
  assert.equal(readUnsubPage("<h1>You have been unsubscribed</h1>"), "done");
  assert.equal(readUnsubPage("<p>You will no longer receive these emails.</p>"), "done");
  assert.equal(readUnsubPage('<form method="post"><button>Unsubscribe</button></form>'), "needs_click");
  assert.equal(readUnsubPage("<p>Are you sure you want to unsubscribe?</p>"), "needs_click");
  assert.equal(readUnsubPage("<p>Welcome</p>"), "unclear");
});

test("only public addresses are opened", async () => {
  const { privateAddress, safeFetch } = await import("../lib/safefetch.ts");
  for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.equal(privateAddress(ip), false, ip);
  await assert.rejects(safeFetch("http://example.com/u"), /Only https/);
  await assert.rejects(safeFetch("https://127.0.0.1/u"), /not a public address/);
  await assert.rejects(safeFetch("https://user:pw@example.com/u"), /credentials/);
});

test("swipe right unsubscribes from any sender's mail, not only mail with the header", () => {
  assert.equal(canUnsubscribe({ participants: [{ name: "Unity" }] }), true);
  assert.equal(canUnsubscribe({ participants: [{ name: "me" }, { name: "Jordan" }] }), true);
  assert.equal(canUnsubscribe({ participants: [{ name: "me" }] }), false);
  assert.equal(canUnsubscribe({ draftId: "d1", participants: [{ name: "Jordan" }] }), false);
});

// Alex's swipes are locked (2026-10-27): left = Done, right = Unsubscribe on the phone layout.
test("phone rows keep swipe left = Done and swipe right = Unsubscribe", () => {
  const src = readFileSync("components/ThreadList.tsx", "utf8");
  assert.match(src, /<SwipeRow canDone=\{t\.inInbox\} canUnsubscribe=\{canUnsubscribe\(t\)\} onDone=\{\(\) => onDone\(i\)\} onUnsubscribe=\{\(\) => onUnsubscribe\(i\)\}>/);
  assert.match(src, /\(dir > 0 \? onUnsubscribe : onDone\)\(\)/);
});
