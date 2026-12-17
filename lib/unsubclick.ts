import type { Browser, Frame, HTTPRequest } from "puppeteer-core";
import { readUnsubPage } from "./unsubparse.ts";
import { assertPublic } from "./safefetch.ts";
import { planUnsubscribe, type Control } from "./unsubplan.ts";

// The step agents used to do by hand: open the sender's unsubscribe page in a headless Chromium,
// press the sender's own unsubscribe / confirm / "unsubscribe from all" control (lib/unsubplan.ts
// decides which), and read whether the page confirmed. Every request the page makes goes through
// the same public-https check as lib/safefetch.ts; websockets and service workers are off.

export type ClickResult = { ok: true; note: string } | { ok: false; final: boolean; note: string };

type Guard = (url: URL) => Promise<void>;

export async function openBrowser(): Promise<Browser> {
  const puppeteer = (await import("puppeteer-core")).default;
  // The Docker image (Dockerfile) ships the distro's Chromium and names it in CHROME_PATH. A container
  // has no user namespaces for Chromium's sandbox, so it runs without one, as the Vercel build does.
  if (process.platform === "linux" && process.env.CHROME_PATH) {
    return puppeteer.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check"],
    });
  }
  if (process.platform === "linux") {
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({ args: await puppeteer.defaultArgs({ args: chromium.args, headless: "shell" }), executablePath: await chromium.executablePath(), headless: "shell" });
  }
  // Local runs (demo checks on the Mac): the installed Chrome.
  const executablePath = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run", "--no-default-browser-check"] });
}

// Runs in the page: tags every control with data-sm-i and describes it. Kept as a string-free
// function so puppeteer can serialise it.
function snapshot(): { controls: Control[]; text: string; html: string } {
  const lc = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const visible = (el: Element) => {
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden" && (el as HTMLElement).getClientRects().length > 0;
  };
  const forms = [...document.forms];
  const labelOf = (el: Element) => {
    const id = el.getAttribute("id");
    const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    return lc(byFor?.textContent || el.closest("label")?.textContent || el.getAttribute("aria-label") || "");
  };
  const controls: Control[] = [];
  document.querySelectorAll("a[href], button, input, select, textarea").forEach((el) => {
    const tag = el.tagName.toLowerCase() as Control["tag"];
    const input = el as HTMLInputElement;
    const type = tag === "input" ? lc(input.type) || "text" : tag === "button" ? "submit" : "";
    if (type === "hidden") return;
    // Checkboxes are often styled away behind their label; anything else must be on screen.
    if (!visible(el) && !(type === "checkbox" || type === "radio")) return;
    const own = tag === "a" || tag === "button" ? lc((el as HTMLElement).innerText) || lc(el.getAttribute("aria-label")) : type === "submit" || type === "button" ? lc(input.value) : "";
    const text = own || labelOf(el) || lc(el.getAttribute("title"));
    const name = lc([el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("placeholder"), el.getAttribute("autocomplete")].join(" "));
    const form = (el as HTMLInputElement).form ? forms.indexOf((el as HTMLInputElement).form!) : -1;
    const i = controls.length;
    el.setAttribute("data-sm-i", String(i));
    controls.push({ i, tag, type, text: text.slice(0, 120), name, form, required: !!input.required || el.getAttribute("aria-required") === "true", checked: !!input.checked, filled: tag === "select" ? !!(el as HTMLSelectElement).value : !!input.value });
  });
  return { controls, text: lc(document.body?.innerText).slice(0, 20000), html: document.documentElement.outerHTML.slice(0, 300_000) };
}

async function pageState(frames: Frame[]) {
  const all = [];
  for (const f of frames) {
    try {
      all.push({ frame: f, ...(await f.evaluate(snapshot)) });
    } catch {
      // detached or cross-origin frame mid-navigation
    }
  }
  return all;
}

export async function clickUnsubscribe(browser: Browser, url: string, email: string, guard: Guard = assertPublic): Promise<ClickResult> {
  // One page in the default context: the serverless Chromium runs as a single process, where a
  // separate browser context crashes it. Cookies are cleared instead, so senders never share any.
  const page = await browser.newPage();
  const checked = new Map<string, Promise<void>>();
  let blocked = "";
  try {
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    const cdp = await page.createCDPSession();
    await cdp.send("Network.clearBrowserCookies");
    await cdp.send("Network.setBlockedURLs", { urls: ["ws://*", "wss://*"] }).catch(() => {});
    page.on("request", (req: HTTPRequest) => {
      if (req.isInterceptResolutionHandled()) return;
      const raw = req.url();
      if (/^(data|blob|about):/.test(raw)) return void req.continue();
      if (/^(image|media|font)$/.test(req.resourceType())) return void req.abort();
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        return void req.abort();
      }
      const key = `${u.protocol}//${u.host}`;
      if (!checked.has(key)) checked.set(key, guard(u));
      checked.get(key)!.then(
        () => req.continue(),
        (e: Error) => {
          if (req.isNavigationRequest() && req.frame() === page.mainFrame()) blocked = e.message;
          req.abort();
        },
      );
    });
    await page.setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36");
    const first = await page.goto(url, { waitUntil: "networkidle2", timeout: 20_000 }).catch((e: Error) => (blocked ? null : Promise.reject(e)));
    if (blocked) return { ok: false, final: true, note: `Not opened: ${blocked}` };
    if (first && first.status() >= 400) return { ok: false, final: false, note: `The sender's page answered HTTP ${first.status()}.` };

    const pressed: string[] = [];
    for (let step = 0; step < 3; step++) {
      const frames = (await pageState(page.frames())).map((f) => ({ ...f, plan: planUnsubscribe(f.controls, f.text) }));
      // Pages that ask "press below and you will no longer receive…" read like a confirmation, so
      // before the first press a page only counts as confirmed when it offers nothing to press.
      if (frames.some((f) => readUnsubPage(f.html) === "done") && (pressed.length || !frames.some((f) => f.plan.kind === "click"))) {
        return { ok: true, note: pressed.length ? `Pressed "${pressed.join('", then "')}"; the sender's page confirmed it (${host(page.url())}).` : `The sender's page confirmed it (${host(page.url())}).` };
      }
      // The main frame first, then any frame (some senders put the form in an iframe).
      let acted = false;
      for (const f of frames) {
        const plan = f.plan;
        if (plan.kind === "blocked") return { ok: false, final: true, note: `${plan.reason} Left for you: Open page, then I did it.` };
        if (plan.kind !== "click") continue;
        for (const i of plan.fill) {
          const el = await f.frame.$(`[data-sm-i="${i}"]`);
          if (!el) continue;
          await el.evaluate((n) => ((n as HTMLInputElement).value = ""));
          await el.type(email);
        }
        for (const i of plan.check) await (await f.frame.$(`[data-sm-i="${i}"]`))?.evaluate((n) => (n as HTMLElement).click());
        const target = await f.frame.$(`[data-sm-i="${plan.target}"]`);
        if (!target) continue;
        pressed.push(plan.label);
        await Promise.all([
          page.waitForNavigation({ waitUntil: "networkidle2", timeout: 12_000 }).catch(() => {}),
          target.evaluate((n) => (n as HTMLElement).click()),
        ]);
        await page.waitForNetworkIdle({ idleTime: 600, timeout: 6_000 }).catch(() => {});
        if (blocked) return { ok: false, final: true, note: `Stopped: ${blocked}` };
        acted = true;
        break;
      }
      if (!acted) break;
    }
    return pressed.length
      ? { ok: false, final: false, note: `Pressed "${pressed.join('", then "')}" but the page didn't confirm.` }
      : { ok: false, final: false, note: "Found no unsubscribe or confirm button on the sender's page." };
  } finally {
    await page.close().catch(() => {});
  }
}

const host = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return u;
  }
};
