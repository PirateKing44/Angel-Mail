import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyOpen, injectPixel, stripPixels, pixelUrl, pixelBlock } from "../lib/tracking.ts";

test("classifies desktop, mobile, tablet and proxies", () => {
  assert.equal(classifyOpen("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)").device, "desktop");
  assert.equal(classifyOpen("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)").client, "Apple Mail");
  assert.equal(classifyOpen("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148").device, "mobile");
  assert.equal(classifyOpen("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15").device, "tablet");
  assert.equal(classifyOpen("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36").device, "mobile");
  assert.equal(classifyOpen("Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17531; Pro)").client, "Outlook");
  assert.equal(classifyOpen("Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17531; Pro)").device, "desktop");
  const g = classifyOpen("Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)");
  assert.deepEqual([g.device, g.client, g.ignore], ["unknown", "Gmail", false]);
  assert.equal(classifyOpen("Mozilla/5.0").client, "Apple Mail (Privacy Protection)");
  assert.equal(classifyOpen("Mimecast URL Protect").ignore, true);
  assert.equal(classifyOpen("python-requests/2.31").ignore, true);
});

test("tracker is a visible 1x1 image and is stripped for display", () => {
  const url = pixelUrl("https://mail.example.com/", "abcDEF123_-xyz");
  assert.equal(url, "https://mail.example.com/t/abcDEF123_-xyz.gif");
  const block = pixelBlock(url);
  assert.match(block, /^<img src="https:\/\/mail\.example\.com\/t\/abcDEF123_-xyz\.gif" width="1" height="1" alt="" style="[^"]*" \/>$/);
  assert.doesNotMatch(block, /display:none/);
  // Copies sent with the earlier hidden-div tracker are still stripped.
  const old = `<div style="display:none;border:0"><img src="${url}" alt=" " width="1" height="0" style="display:none" /></div>`;
  assert.equal(stripPixels(`<p>a</p>${old}`), "<p>a</p>");
  const html = `<p>Hi</p>${block}<div class="gmail_quote">On Tue…</div>`;
  assert.equal(stripPixels(html), '<p>Hi</p><div class="gmail_quote">On Tue…</div>');
  assert.equal(stripPixels(injectPixel("<p>Hi</p></body>", url)), "<p>Hi</p></body>");
  // A bare pixel (older sends) is stripped too; ordinary images survive.
  assert.equal(stripPixels(`<p>x</p><img src="${url}" width="1" height="1">`), "<p>x</p>");
  assert.equal(stripPixels('<img src="https://x.com/logo.gif">'), '<img src="https://x.com/logo.gif">');
});
