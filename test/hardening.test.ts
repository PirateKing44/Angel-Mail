// SEC.2: the security audit's fixes (ops/security-audit-2026-11-24). Each one keeps what the app does
// for real mail and closes what a crafted input could do. The rewritten parsers are checked against
// the patterns they replace on ordinary input, and timed on the inputs that used to stall them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMime, dropBlocks, formatPerson, htmlToText, mapLinks, parsePeople, parsePerson, sendableAddress, stripTags } from "../lib/mime.ts";
import { parseInvite, videoLink } from "../lib/ics.ts";
import { stripPixels, pixelBlock } from "../lib/tracking.ts";
import { bodyUnsubscribeLinks, readUnsubPage } from "../lib/unsubparse.ts";
import { GMAIL_PATH } from "../lib/gmailids.ts";
import { envKeyFits } from "../lib/ai.ts";
import { fromOurApp, openedDirectly } from "../lib/fetchsite.ts";
import { makeLinkCode, openLinkCode, LINK_CODE_MS } from "../lib/linkconfirm.ts";
import { isLinkCode } from "../lib/linkcode.ts";
import { keyringFrom } from "../lib/crypt.ts";
import { factCheck } from "../lib/factcheck.ts";

const fast = (label: string, fn: () => unknown, ms = 300) => {
  const t = performance.now();
  fn();
  const took = performance.now() - t;
  assert.ok(took < ms, `${label} took ${took.toFixed(0)} ms`);
};

// ---------- Addresses and headers (C14, NV10) ----------

// The pattern parsePerson used before SEC.2.
function oldParsePerson(raw: string) {
  const s = raw.trim();
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: "", email: s.replace(/^<|>$/g, "").toLowerCase() };
}

test("parsePerson: the same answer as the old pattern on everyday and odd From values", () => {
  const cases = [
    "Jordan Lee <Jordan@Example.com>",
    '"Lee, Jordan" <jordan@example.com>',
    "  <sam@x.io>  ",
    "sam@x.io",
    '"Priya" <priya@n.co>',
    "Priya <priya@n.co",
    '"Pri"ya" <p@n.co>',
    'Priya" <p@n.co>',
    '"Priya <p@n.co>',
    "<>",
    "< >",
    "a <b> <c@d.e>",
    "a<b@c.d>",
    '"" <x@y.z>',
    "Name <x@y.z> trailing",
    "Name <x>y@z.z>",
    "\t Tabbed  Name\t<t@x.io>",
    "",
    "Ünïcödé Näme <u@x.de>",
  ];
  for (const c of cases) assert.deepEqual(parsePerson(c), oldParsePerson(c), JSON.stringify(c));
  // Random strings over the characters that matter.
  const chars = ['"', "<", ">", " ", "a", "@", ".", "\t"];
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 3000; i++) {
    const s = Array.from({ length: Math.floor(rand() * 14) }, () => chars[Math.floor(rand() * chars.length)]).join("");
    assert.deepEqual(parsePerson(s), oldParsePerson(s), JSON.stringify(s));
  }
});

test("parsePerson: a From header with a long run of spaces stays fast", () => {
  fast("parsePerson", () => parsePerson(`a${" ".repeat(64_000)}b <x@example.com>`), 50);
  assert.equal(parsePerson(`a${" ".repeat(64_000)}b <x@example.com>`).email, "x@example.com");
});

test("a recipient can't add a header line: agents' line breaks are dropped, the MIME never carries them", () => {
  assert.equal(sendableAddress("bob@corp.example"), true);
  for (const bad of ["bob@corp.example\r\nreply-to: attacker@evil.example", "bob@corp.example\nbcc: x@y.z", "bob @corp.example", "bob@corp", "a<b@c.d", "b@c.d>"]) assert.equal(sendableAddress(bad), false, bad);
  const raw = buildMime({
    from: { name: "Owner", email: "owner@example.com" },
    to: [{ name: "Bob\r\nBcc: spy@evil.example", email: "bob@corp.example\r\nreply-to: attacker@evil.example" }],
    cc: [],
    bcc: [],
    subject: "Hello\r\nBcc: spy@evil.example",
    html: "<p>Hi</p>",
    inReplyTo: "<a@b>\r\nX-Evil: 1",
  });
  const head = raw.slice(0, raw.indexOf("\r\n\r\n"));
  const lines = head.split("\r\n").filter((l) => !/^\s/.test(l));
  assert.ok(!lines.some((l) => /^(reply-to|bcc|x-evil):/i.test(l)), head);
  assert.ok(lines.some((l) => l.startsWith("To: ")));
  // An ordinary person is written as before.
  assert.equal(formatPerson({ name: "Jordan Lee", email: "jordan@example.com" }), "Jordan Lee <jordan@example.com>");
  assert.equal(formatPerson({ name: "Lee, Jordan", email: "jordan@example.com" }), '"Lee, Jordan" <jordan@example.com>');
  assert.equal(formatPerson({ name: "", email: "sam@x.io" }), "sam@x.io");
  assert.deepEqual(parsePeople("Jordan <j@x.com>, sam@x.io"), [
    { name: "Jordan", email: "j@x.com" },
    { name: "", email: "sam@x.io" },
  ]);
});

// ---------- Tags, links and blocks (NV9, C5) ----------

// htmlToText as it was before SEC.2.
function oldHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => (text === href ? href : `${text} (${href})`))
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const NEWSLETTER = `<html><head><style>.x{color:red}</style></head><body><div class="gmail_default"><p>Hi Alex,</p>
<p>See <a href="https://example.com/a?x=1&amp;y=2" target="_blank">the plan</a> and <a href="https://example.com/b">https://example.com/b</a>.</p>
<ul><li class="i">One</li><li>Two &amp; three</li></ul><table><tr><td>Cell</td></tr></table><br/>Thanks<br>
<A HREF="https://x.example/u">Unsubscribe</A> · <a name="top">anchor</a> <a href="mailto:a@b.c">mail</a>
<style type="text/css">p{margin:0}</style><img src="cid:logo" alt="logo"> &nbsp;&lt;tag&gt; &quot;q&quot; &#39;s</div></body></html>`;

test("htmlToText: the same text as before for real mail", () => {
  for (const h of [NEWSLETTER, '<p>Hi</p><p>See <a href="https://x.com">site</a></p>', "plain text", "<div>a</div><div>b</div>", '<a href="u">x</a><a href="v">y</a>', "<a href=\"u\">open"]) {
    assert.equal(htmlToText(h), oldHtmlToText(h), h);
  }
});

test("htmlToText, links and blocks: inputs that used to stall now take milliseconds", () => {
  fast("htmlToText <", () => htmlToText("<".repeat(64_000)));
  fast("htmlToText <li", () => htmlToText("<li".repeat(32_000)));
  fast("htmlToText unclosed <a", () => htmlToText('<a href="x">'.repeat(16_000)));
  fast("htmlToText unclosed <style", () => htmlToText("<style>".repeat(16_000)));
  fast("stripTags", () => stripTags("<".repeat(64_000)));
  fast("mapLinks one long tag", () => mapLinks(`<a ${' href="x"'.repeat(8_000)}`, (h) => h));
  fast("dropBlocks", () => dropBlocks("<script".repeat(16_000), "script"));
});

test("stripPixels: our pixel still comes out; unclosed <img can't stall it", () => {
  const px = pixelBlock("https://mail.example.com/t/abcdefgh12345678.gif");
  assert.equal(stripPixels(`<p>Hi</p>${px}`), "<p>Hi</p>");
  assert.equal(stripPixels(`<p>Hi</p><div style="display:none;max-height:0">${px}</div>`), "<p>Hi</p>");
  assert.equal(stripPixels('<img src="https://other.example/logo.png">'), '<img src="https://other.example/logo.png">');
  fast("stripPixels", () => stripPixels("<img ".repeat(16_000)));
});

test("unsubscribe links in the body: found as before, fast on unclosed links", () => {
  const html = `<p>News</p><a href="https://x.example/prefs">Manage email preferences</a> <a class="u" href='https://x.example/unsub?u=1&amp;t=2'><b>Unsubscribe</b></a> <a href="http://x.example/u">unsubscribe</a>`;
  assert.deepEqual(bodyUnsubscribeLinks(html), ["https://x.example/unsub?u=1&t=2", "https://x.example/prefs"]);
  fast("bodyUnsubscribeLinks", () => bodyUnsubscribeLinks('<a href="x">'.repeat(16_000)));
  assert.equal(readUnsubPage("<html><script>var a='<b>'</script><p>You have been unsubscribed.</p></html>"), "done");
  fast("readUnsubPage", () => readUnsubPage("<script".repeat(16_000)));
});

test("invitations: same meeting link as before, and a DESCRIPTION full of '<' or links is read at once", () => {
  assert.equal(videoLink("Join: https://us02web.zoom.us/j/123?pwd=x more"), "https://us02web.zoom.us/j/123?pwd=x");
  assert.equal(videoLink("see https://example.com/doc then https://meet.google.com/abc-defg-hij"), "https://meet.google.com/abc-defg-hij");
  assert.equal(videoLink("https://a.example/redirect?u=https://zoom.us/j/9"), "https://a.example/redirect?u=https://zoom.us/j/9");
  assert.equal(videoLink("no meeting here https://example.com"), "");
  const ics = (desc: string, loc = "") =>
    ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:x@example.com", "DTSTART:20261201T150000Z", "DTEND:20261201T160000Z", "SUMMARY:Call", `LOCATION:${loc}`, `DESCRIPTION:${desc}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  fast("parseInvite <", () => parseInvite(ics("<".repeat(256_000)), "me@example.com"));
  fast("parseInvite https", () => parseInvite(ics("https://".repeat(32_000), "https://".repeat(32_000)), "me@example.com"));
  const inv = parseInvite(ics("Agenda<br>Join https://zoom.us/j/5"), "me@example.com");
  assert.equal(inv?.conferenceUrl, "https://zoom.us/j/5");
  assert.equal(inv?.description, "Agenda\nJoin https://zoom.us/j/5");
});

test("fact check: a long run of letters in a source can't stall it", () => {
  const sources = { notes: "", own: [], others: ["a".repeat(32_000)], people: [], now: Date.now() };
  fast("factCheck", () => factCheck("Thanks, see you then.", sources), 300);
});

// ---------- Gmail ids (O65) ----------

test("Gmail API paths: only Gmail's id characters, so an id can't become another endpoint", () => {
  for (const ok of ["/threads/18c9f0e2a1b2c3d4/modify", "/messages/abc_DEF-123/attachments/ANGjdJ8-xyz_", "/drafts/r-1234567890", "/settings/sendAs", "/threads"]) assert.ok(GMAIL_PATH.test(ok), ok);
  for (const bad of ["/threads/18c9/trash?/modify", "/threads/../messages/1/trash", "/threads/a%2Fb/modify", "/threads/a b", "/threads//modify", "/threads/a#x", "threads/a"]) assert.ok(!GMAIL_PATH.test(bad), bad);
});

// ---------- The operator's env key (C4) ----------

test("env keys go only to the provider's own address", () => {
  assert.equal(envKeyFits("", "https://api.openai.com/v1"), true);
  assert.equal(envKeyFits(null, "https://api.openai.com/v1"), true);
  assert.equal(envKeyFits("https://api.openai.com/v1/", "https://api.openai.com/v1"), true);
  assert.equal(envKeyFits("https://collector.example/v1", "https://api.openai.com/v1"), false);
  assert.equal(envKeyFits("https://x.example", ""), false);
});

// ---------- Sign-in from the apps (C1, C6) ----------

const req = (h: Record<string, string>) => ({ headers: new Headers(h) });

test("handoff: only a page opened directly, only by our apps", () => {
  assert.equal(openedDirectly(req({})), true);
  assert.equal(openedDirectly(req({ "sec-fetch-site": "none" })), true);
  for (const site of ["cross-site", "same-site", "same-origin"]) assert.equal(openedDirectly(req({ "sec-fetch-site": site })), false, site);
  assert.equal(fromOurApp(req({ "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) AngelMail/1.2.0 Chrome/138.0 Electron/44.0.0 Safari/537.36" })), true);
  assert.equal(fromOurApp(req({ "user-agent": "SterlingMailApp/2.0 (iPhone; native)" })), true);
  assert.equal(fromOurApp(req({ "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" })), false);
  assert.equal(fromOurApp(req({ "user-agent": "Mozilla/5.0 (iPhone) Version/26.0 Mobile/15E148 Safari/604.1" })), false);
  assert.equal(fromOurApp(req({})), false);
});

test("an inbox added from an app links only for the session of the owner who started it", () => {
  const ring = keyringFrom({ SESSION_SECRET: "x".repeat(40) });
  const other = keyringFrom({ SESSION_SECRET: "y".repeat(40) });
  const now = 1_800_000_000_000;
  const code = makeLinkCode({ owner: "Owner@Example.com", inbox: "Work@Example.org", name: "Work", tokens: { access_token: "ya29.a", expires_in: 3599, refresh_token: "1//r" }, nonce: "n1" }, now, ring);
  assert.ok(isLinkCode(code));
  assert.ok(!code.includes("ya29") && !code.includes("work@example.org"), "the code is sealed");
  const g = openLinkCode(code, "owner@example.com", now + 60_000, ring);
  assert.equal(g?.inbox, "work@example.org");
  assert.equal(g?.tokens.refresh_token, "1//r");
  assert.equal(g?.nonce, "n1");
  assert.equal(openLinkCode(code, "attacker@example.com", now, ring), null, "another owner's session");
  assert.equal(openLinkCode(code, "owner@example.com", now + LINK_CODE_MS + 1, ring), null, "expired");
  assert.equal(openLinkCode(code, "owner@example.com", now, other), null, "another server's key");
  assert.equal(openLinkCode(code.slice(0, -4) + "AAAA", "owner@example.com", now, ring), null, "tampered");
  assert.equal(openLinkCode("work@example.org", "owner@example.com", now, ring), null, "an address isn't a code");
  assert.equal(isLinkCode("work@example.org"), false);
});

// ---------- Internal addresses (C16) ----------

test("every spelling of an internal address is refused; public IPv6 still opens", async () => {
  const { privateAddress } = await import("../lib/safefetch.ts");
  for (const ip of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:a00:1", "::ffff:c0a8:101", "::7f00:1", "::ffff:0:7f00:1", "64:ff9b::7f00:1", "64:ff9b:1::1", "2002:7f00:1::1", "2001::1", "2001:db8::1", "100::1", "fec0::1", "ff02::1", "[::ffff:127.0.0.1]", "::ffff:127.0.0.1", "not-an-ip"]) {
    assert.equal(privateAddress(ip), true, ip);
  }
  for (const ip of ["2606:4700::1111", "2a00:1450:4001:82a::200e", "64:ff9b::808:808", "2002:808:808::1", "::ffff:8.8.8.8", "::ffff:808:808"]) assert.equal(privateAddress(ip), false, ip);
});
