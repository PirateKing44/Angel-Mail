// Angel Mail for Mac: a native window around the web app.
// The name shown (Dock, menu bar, window) is APP_NAME and the packager's name in package.json. The
// package.json "name" (sterling-mail-desktop) stays: Electron keeps the session and its Keychain
// key under it, so renaming it would sign the app out (docs/RENAME-INTERNAL.md).
// Which server it opens: SM_URL, else url.txt beside this file (git-ignored, a build pinned to one
// server), else the address given in the first-run window, else the local dev server when run from
// source (server.mjs). The menu's "Change Server Address…" asks again unless the build is pinned.
import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, net, screen, shell, session } from "electron";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname, extname, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostname } from "node:os";
import * as agents from "./agents.mjs";
import { cleanServer, hostedServer, pickServer, looksLikeServer } from "./server.mjs";
import { contextMenuItems } from "./contextmenu.mjs";
import { outsideLink, expectingSignIn, handoffEmail } from "./links.mjs";
import * as updates from "./update.mjs";
// claude-code.mjs is cli/claude-code.mjs, copied in by `npm start` and `npm run package` (one recipe).
import { findClaude, runClaude } from "./claude-code.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The product's name (lib/brand.ts DEFAULT_APP_NAME; test/brand.test.ts keeps them the same).
const APP_NAME = "Angel Mail";
const urlFile = join(here, "url.txt");
const savedFile = () => join(app.getPath("userData"), "server.json");
const windowFile = () => join(app.getPath("userData"), "window.json");
// Where Check for Updates… looks (update.mjs): SM_UPDATE_URL, else this file (git-ignored).
const updateFile = join(here, "update-url.txt");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on("second-instance", () => origin && showWindow());

let START_URL = "";
let origin = "";
let pinned = false;
let win = null;
let pendingDeepLink = null;
// Cmd+Q, the Dock's Quit, logging out: only then does the main window really close (see createWindow).
let quitting = false;
app.on("before-quit", () => (quitting = true));

// Bring the main window back, the same page as when it was closed.
function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function useServer(url) {
  START_URL = url;
  origin = new URL(url).origin;
}

// The first-run window: the address is checked against GET /api/health before it is kept.
let setupWin = null;
function askForServer(current = "") {
  if (setupWin) {
    setupWin.focus();
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let done = false;
    setupWin = new BrowserWindow({
      width: 480,
      height: 400,
      resizable: false,
      title: APP_NAME,
      titleBarStyle: "hiddenInset",
      backgroundColor: "#FDFBF7",
      webPreferences: { contextIsolation: true, sandbox: true, preload: join(here, "setup-preload.cjs") },
    });
    const mine = (e) => e.sender === setupWin?.webContents;
    ipcMain.handle("setup:info", (e) => (mine(e) ? { name: APP_NAME, current, hosted: hostedServer(process.env) } : {}));
    ipcMain.handle("setup:connect", async (e, address) => {
      if (!mine(e)) return { ok: false, error: "Not allowed" };
      const c = cleanServer(address);
      if (!c.ok) return c;
      try {
        const res = await fetch(`${c.origin}/api/health`, { signal: AbortSignal.timeout(8000), redirect: "error" });
        if (!looksLikeServer(await res.json().catch(() => null))) return { ok: false, error: `${c.origin} answered, but it isn't an ${APP_NAME} server.` };
      } catch {
        return { ok: false, error: `Couldn't reach ${c.origin}. Check the address and your connection.` };
      }
      writeFileSync(savedFile(), JSON.stringify({ url: c.origin }, null, 2) + "\n");
      done = true;
      resolve(c.origin);
      setupWin?.close();
      return { ok: true };
    });
    setupWin.on("closed", () => {
      ipcMain.removeHandler("setup:info");
      ipcMain.removeHandler("setup:connect");
      setupWin = null;
      if (!done) resolve(null);
    });
    // The window never navigates or opens anything.
    setupWin.webContents.on("will-navigate", (e) => e.preventDefault());
    setupWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    setupWin.loadFile(join(here, "setup.html"));
  });
}

async function changeServer() {
  const url = await askForServer(origin);
  if (!url) return;
  useServer(url);
  if (win) {
    win.loadURL(START_URL);
    showWindow();
  } else createWindow();
}

// Google refuses sign-in inside embedded app windows, so sign-in and "Add account" open in the
// system browser, which hands the result back through sterlingmail:// links. angelmail:// is the same
// (registered alongside, N.1c; the server switches to it once installed apps have both).
for (const scheme of ["sterlingmail", "angelmail"]) app.setAsDefaultProtocolClient(scheme);

// Email links (roadmap UI.12): once this app is the default email app (Settings → Inbox → Email
// links, or Mail → Settings → Default email reader), macOS hands it mailto: links. A page of ours
// that is already up gets the link as sm-mailto and opens a new email (MailApp.tsx); otherwise the
// window loads /?mailto=<link>, which does the same once signed in. Nothing is sent from a link.
const isMailto = (raw) => /^mailto:/i.test(String(raw || ""));
const mailtoPage = (raw) => `${origin}/?mailto=${encodeURIComponent(raw)}`;
function openMailto(raw) {
  if (raw.length > 64_000) return showWindow();
  const contents = win.webContents;
  let ours = false;
  try {
    ours = new URL(contents.getURL()).origin === origin;
  } catch {}
  if (ours && !contents.isLoading()) contents.executeJavaScript(`window.dispatchEvent(new CustomEvent("sm-mailto", { detail: ${JSON.stringify(raw)} }))`).catch(() => {});
  else win.loadURL(mailtoPage(raw));
  showWindow();
}

// When this app last sent a sign-in to the system browser (openOutside), so the answer is expected.
let signInStartedAt = null;

function confirmSignIn(email) {
  const choice = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ["Sign In", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    message: email ? `Sign in to ${APP_NAME} as ${email}?` : `Sign in to ${APP_NAME}?`,
    detail: "This sign-in wasn't started in this app. Sign in only if you just signed in yourself.",
  });
  return choice === 0;
}

function handleDeepLink(raw) {
  if (!win) {
    pendingDeepLink = raw;
    // Already running with the window gone: open one for it (at launch, createWindow comes by itself).
    if (origin && app.isReady()) createWindow();
    return;
  }
  if (isMailto(raw)) return openMailto(raw);
  let u;
  try {
    u = new URL(raw);
  } catch {
    return;
  }
  const kind = u.host || u.pathname.replace(/^\/+/, "");
  if (kind === "auth") {
    const token = u.searchParams.get("token") || "";
    // A sign-in this app didn't start (a link someone sent) is shown first: it would put the app in
    // that account (SEC.2).
    if (!expectingSignIn(signInStartedAt) && !confirmSignIn(handoffEmail(token))) return showWindow();
    signInStartedAt = null;
    win.loadURL(`${origin}/api/auth/handoff?token=${encodeURIComponent(token)}`);
  }
  else if (kind === "linked") win.loadURL(`${origin}/?account=${encodeURIComponent(u.searchParams.get("account") || "")}`);
  showWindow();
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});

function restoredBounds() {
  const saved = readJson(windowFile());
  if (!saved || typeof saved.width !== "number" || typeof saved.height !== "number") return { width: 1280, height: 820 };
  const width = Math.max(720, Math.round(saved.width));
  const height = Math.max(480, Math.round(saved.height));
  if (typeof saved.x !== "number" || typeof saved.y !== "number") return { width, height, maximized: !!saved.maximized };
  const rect = { x: Math.round(saved.x), y: Math.round(saved.y), width, height };
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    rect.x + 80 > a.x && rect.x < a.x + a.width - 80 && rect.y + 40 > a.y && rect.y < a.y + a.height - 40,
  );
  return onScreen ? { ...rect, maximized: !!saved.maximized } : { width, height, maximized: !!saved.maximized };
}

function createWindow() {
  const bounds = restoredBounds();
  win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 720,
    minHeight: 480,
    title: APP_NAME,
    titleBarStyle: "hiddenInset",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121412" : "#FDFBF7",
    // plugins: Chromium's PDF viewer, for the attachment preview.
    webPreferences: { contextIsolation: true, sandbox: true, plugins: true, spellcheck: true, preload: join(here, "preload.cjs") },
  });
  if (bounds.maximized) win.maximize();
  let saveTimer = null;
  const persistBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isFullScreen()) return;
      try {
        const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
        writeFileSync(windowFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
      } catch {
        // Ignore non-fatal disk errors when saving window geometry.
      }
    }, 300);
  };
  win.on("resize", persistBounds);
  win.on("move", persistBounds);
  win.on("maximize", persistBounds);
  win.on("unmaximize", persistBounds);
  // Started by an email link: open straight on the new email.
  if (isMailto(pendingDeepLink)) {
    win.loadURL(mailtoPage(pendingDeepLink));
    pendingDeepLink = null;
  } else win.loadURL(START_URL);
  // On a Mac the red button (and Cmd+W) hides the window instead of closing it, so the app keeps the
  // page loaded and opens again at once from the Dock. The list keeps refreshing itself each minute
  // as it does on screen. Quitting still closes it.
  win.on("close", (e) => {
    if (quitting || process.platform !== "darwin") return;
    e.preventDefault();
    // Hiding a full-screen window leaves a black Space behind: leave full screen first.
    if (win.isFullScreen()) {
      win.once("leave-full-screen", () => win?.hide());
      win.setFullScreen(false);
    } else win.hide();
  });
  win.on("closed", () => (win = null));

  const isSignIn = (url) => url.startsWith(`${origin}/api/auth/google`) || url.startsWith("https://accounts.google.com/");
  const internal = (url) => url.startsWith(origin) && !isSignIn(url);
  const openOutside = (url) => {
    // Sign-in goes to the system browser in app mode, so the result comes back to this app.
    if (url.startsWith(`${origin}/api/auth/google`)) {
      if (!/[?&]app=1/.test(url)) url += (url.includes("?") ? "&" : "?") + "app=1";
      signInStartedAt = Date.now();
      return void shell.openExternal(url);
    }
    // Web, mail and phone links open; another app's link (from an email) only once the owner says yes.
    const link = outsideLink(url);
    if (link.kind === "never") return;
    if (link.kind === "ask") {
      const choice = dialog.showMessageBoxSync(win, {
        type: "question",
        buttons: ["Open", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `Open this ${link.scheme.replace(/:$/, "")} link in another app?`,
        detail: url.length > 300 ? `${url.slice(0, 300)}…` : url,
      });
      if (choice !== 0) return;
    }
    shell.openExternal(url);
  };

  // An attachment's "Open in a new window" gets its own window; other pages of ours stay in this one.
  const isAttachment = (url) => url.startsWith(`${origin}/api/attachments/`);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAttachment(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { width: 980, height: 900, backgroundColor: "#323639", webPreferences: { contextIsolation: true, sandbox: true, plugins: true } },
      };
    }
    if (!internal(url)) openOutside(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!internal(url)) {
      e.preventDefault();
      openOutside(url);
    }
  });
  win.webContents.on("will-redirect", (e, url) => {
    if (!internal(url)) {
      e.preventDefault();
      openOutside(url);
    }
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    // -3 is ERR_ABORTED (normal when a navigation is cancelled or redirected to the browser).
    if (!isMainFrame || code === -3 || url.startsWith("file://")) return;
    win?.loadFile(join(here, "offline.html"), {
      query: { url: START_URL, err: desc ? `Couldn't connect (${desc}).` : "", change: pinned ? "0" : "1" },
    });
  });

  if (pendingDeepLink) {
    const link = pendingDeepLink;
    pendingDeepLink = null;
    win.webContents.once("did-finish-load", () => handleDeepLink(link));
  }
}

// Attachment downloads go straight to ~/Downloads (never a save dialog), with a toast in the page and
// the Dock's Downloads stack bouncing when done. The request carries the app's own session cookie.
function uniquePath(dir, name) {
  const ext = extname(name);
  const stem = basename(name, ext);
  let path = join(dir, name);
  for (let i = 1; existsSync(path); i++) path = join(dir, `${stem} (${i})${ext}`);
  return path;
}

function tellPage(contents, state, name) {
  if (!contents || contents.isDestroyed()) return;
  const detail = JSON.stringify({ state, name });
  contents.executeJavaScript(`window.dispatchEvent(new CustomEvent("sm-download", { detail: ${detail} }))`).catch(() => {});
}

// The right-click menu (contextmenu.mjs): spelling fixes on an underlined word, then the usual edit
// items. Electron shows none by itself. Every window gets it, the setup window and attachments too.
function handleContextMenus() {
  app.on("web-contents-created", (_e, contents) => {
    contents.on("context-menu", (_event, params) => {
      const run = {
        replace: (item) => contents.replaceMisspelling(item.word),
        learn: (item) => contents.session.addWordToSpellCheckerDictionary(item.word),
        copyLink: (item) => clipboard.writeText(item.url),
        lookUp: () => contents.showDefinitionForSelection(),
      };
      const template = contextMenuItems(params, { mac: process.platform === "darwin" }).map(({ action, word, url, ...item }) =>
        action ? { ...item, click: () => run[action]({ word, url }) } : item,
      );
      if (!template.length) return;
      const owner = BrowserWindow.fromWebContents(contents);
      Menu.buildFromTemplate(template).popup(owner ? { window: owner } : {});
    });
  });
}

function handleDownloads() {
  session.defaultSession.on("will-download", (_event, item, contents) => {
    const name = item.getFilename() || "attachment";
    const path = uniquePath(app.getPath("downloads"), name);
    item.setSavePath(path);
    tellPage(contents, "started", basename(path));
    item.once("done", (_e, state) => {
      tellPage(contents, state, basename(path));
      if (state === "completed" && process.platform === "darwin") app.dock?.downloadFinished(path);
    });
  });
}

// Draft for me: the page hands over the prompt; Claude Code writes the draft on this Mac's own plan.
// Only the app's own pages may ask, one draft at a time.
const fromApp = (e) => {
  try {
    return new URL(e.senderFrame?.url || "").origin === origin;
  } catch {
    return false;
  }
};
let drafting = Promise.resolve();
function handleClaude() {
  ipcMain.handle("sm-claude-status", (e) => (fromApp(e) ? { available: !!findClaude(), host: hostname().replace(/\.local$/, "") } : { available: false }));
  ipcMain.handle("sm-claude-draft", (e, req) => {
    if (!fromApp(e)) return { ok: false, error: "Not allowed" };
    const run = drafting.then(() => runClaude({ system: req?.system, prompt: req?.prompt, schema: req?.schema }));
    drafting = run.catch(() => undefined);
    return run;
  });
}

// Check for Updates… (update.mjs): reads the feed, downloads and checks the newer build, then puts it
// in place of this app when it quits, and restarts it when asked. One update at a time; the menu
// item says where it is ("Downloading Update… 40%", "Restart to Update to 0.2.0…").
let update = { state: "idle" };
function setUpdate(next) {
  update = next;
  setMenu();
}
function updateLabel() {
  if (update.state === "checking") return "Checking for Updates…";
  if (update.state === "downloading") return `Downloading Update… ${Math.round(update.progress * 100)}%`;
  if (update.state === "ready") return `Restart to Update to ${update.version}…`;
  return "Check for Updates…";
}
// Update messages are sheets on the main window (shown first if hidden): a free-floating alert would
// hold up the app's main process until it is answered.
function ask(options) {
  if (win) showWindow();
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}
const tell = (message, detail, type = "info") => ask({ type, message, detail, buttons: ["OK"] });

async function checkForUpdates() {
  if (update.state === "ready") return offerRestart();
  if (update.state !== "idle") return;
  if (!app.isPackaged) return tell("Running from source", "Check for Updates replaces the installed app. Here, pull the newest code and run npm start again.");
  const feed = updates.pickFeed({ env: process.env, fileText: existsSync(updateFile) ? readFileSync(updateFile, "utf8") : "" });
  if (!feed.url) return tell("No update address", feed.error || `This copy of ${APP_NAME} was built without an update address, so it can't update itself. Install the newest version by hand once; builds made with publish.mjs update themselves.`);
  setUpdate({ state: "checking" });
  try {
    const found = await updates.checkFeed({ feedUrl: feed.url, current: app.getVersion(), arch: process.arch, fetch: net.fetch });
    if (found.state === "current") {
      setUpdate({ state: "idle" });
      return tell("You're up to date", `${APP_NAME} ${app.getVersion()} is the newest version.`);
    }
    if (found.state === "no-build") throw new Error(`${APP_NAME} ${found.version} is out, but not yet for this Mac (${process.arch}).`);
    const bundle = updates.bundleOf(app.getPath("exe"));
    const problem = updates.placeProblem(bundle, { writable: !!bundle && updates.canWrite(dirname(bundle)) });
    if (problem) throw new Error(problem);
    setUpdate({ state: "downloading", version: found.version, progress: 0 });
    const zip = join(app.getPath("temp"), `angel-mail-update-${found.version}.zip`);
    let shown = 0;
    await updates.download(found.file, zip, {
      fetch: net.fetch,
      onProgress: (p) => {
        win?.setProgressBar(p);
        // The menu is rebuilt every 5%, not on every chunk.
        if (p - shown >= 0.05) {
          shown = p;
          setUpdate({ ...update, progress: p });
        }
      },
    });
    win?.setProgressBar(2); // indeterminate while it unzips and checks
    const staged = updates.stage({ zip, bundle, version: found.version });
    rmSync(zip, { force: true });
    win?.setProgressBar(-1);
    setUpdate({ state: "ready", version: found.version, notes: found.notes, staged, bundle });
    return offerRestart();
  } catch (e) {
    win?.setProgressBar(-1);
    setUpdate({ state: "idle" });
    return tell(`Couldn't update ${APP_NAME}`, e?.message || String(e), "warning");
  }
}

async function offerRestart() {
  const { response } = await ask({
    type: "info",
    message: `${APP_NAME} ${update.version} is ready`,
    detail: [update.notes, `Restart now to finish updating. Or keep working: it goes in the next time ${APP_NAME} quits.`].filter(Boolean).join("\n\n"),
    buttons: ["Restart Now", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  // Starts the app again once this one has exited, which is after the swap below.
  app.relaunch();
  app.quit();
}

// The swap happens here, after every window has closed: two renames, then the old copy is removed.
app.on("will-quit", () => {
  if (update.state !== "ready") return;
  try {
    updates.swapIn({ bundle: update.bundle, staged: update.staged });
  } catch (e) {
    console.error(`Update not installed: ${e?.message || e}`);
  }
});

// Keep Cmd+K, Cmd+; and friends for the app: the menu only carries standard edit/window items.
function setMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_NAME,
        submenu: [
          // Named here: Electron would say "sterling-mail-desktop" (package.json's name, which also
          // names the data folder with the sign-in, so it stays).
          { role: "about", label: `About ${APP_NAME}` },
          { label: updateLabel(), enabled: update.state === "idle" || update.state === "ready", click: () => checkForUpdates() },
          { type: "separator" },
          {
            label: "Settings…",
            click: () => {
              showWindow();
              win?.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent("sm-open-settings"))`).catch(() => {});
            },
          },
          // A build pinned to one server (SM_URL, url.txt) has nothing to change.
          ...(pinned ? [] : [{ label: "Change Server Address…", click: () => changeServer() }]),
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide", label: `Hide ${APP_NAME}` },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit", label: `Quit ${APP_NAME}` },
        ],
      },
      { role: "editMenu" },
      { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
      { role: "windowMenu" },
    ]),
  );
}

// Settings → AI connections → one-click connect (agents.mjs). Only Sterling Mail's own pages may
// ask, and the server address is always this app's own, never one the page passes in.
function handleAgents() {
  const ours = (e) => {
    if (new URL(e.senderFrame?.url || "about:blank").origin !== origin) throw new Error("Not allowed");
  };
  ipcMain.handle("agents:status", (e) => (ours(e), agents.status()));
  ipcMain.handle("agents:install", (e, id, token) => (ours(e), agents.install(String(id), { url: `${origin}/mcp`, token: String(token) })));
  ipcMain.handle("agents:remove", (e, id) => (ours(e), agents.remove(String(id))));
}

// Settings → Inbox → Email links: is this app the default for mailto:, and make it so. Only the
// app's own pages may ask.
function handleMailDefault() {
  ipcMain.handle("mail:isDefault", (e) => fromApp(e) && app.isDefaultProtocolClient("mailto"));
  ipcMain.handle("mail:makeDefault", (e) => fromApp(e) && app.setAsDefaultProtocolClient("mailto"));
}

function handleAppIpc() {
  const offlineHref = pathToFileURL(join(here, "offline.html")).href;
  const fromOffline = (e) => (e.senderFrame?.url || "").split("?")[0] === offlineHref;
  ipcMain.handle("app:openExternal", (e, raw) => {
    if (!fromApp(e)) return false;
    const link = outsideLink(String(raw || ""));
    if (link.kind !== "open") return false;
    shell.openExternal(String(raw));
    return true;
  });
  ipcMain.handle("app:setBadge", (e, count) => {
    if (!fromApp(e) || process.platform !== "darwin") return;
    const n = Math.max(0, Math.min(999, Math.floor(Number(count) || 0)));
    app.dock?.setBadge(n > 0 ? (n > 99 ? "99+" : String(n)) : "");
  });
  ipcMain.handle("app:retry", (e) => {
    if (!fromApp(e) && !fromOffline(e)) return;
    if (win && START_URL) win.loadURL(START_URL);
  });
  ipcMain.handle("app:changeServer", async (e) => {
    if ((!fromApp(e) && !fromOffline(e)) || pinned) return;
    const next = await askForServer(START_URL);
    if (!next) return;
    useServer(next);
    if (win) win.loadURL(START_URL);
  });
}

app.whenReady().then(async () => {
  // A packaged build gets its Dock icon from icon.icns; `npm start` would show Electron's.
  if (!app.isPackaged) app.dock?.setIcon(join(here, "icon.png"));
  const pick = pickServer({
    env: process.env,
    fileUrl: existsSync(urlFile) ? readFileSync(urlFile, "utf8") : "",
    saved: readJson(savedFile()),
    packaged: app.isPackaged,
  });
  pinned = !!pick?.pinned;
  handleContextMenus();
  setMenu();
  const url = pick?.url || (await askForServer());
  if (!url) return app.quit();
  useServer(url);
  handleAgents();
  handleDownloads();
  handleClaude();
  handleMailDefault();
  handleAppIpc();
  createWindow();
  // Clicking the Dock icon brings the window back (hidden, minimized, or closed).
  app.on("activate", () => origin && showWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
