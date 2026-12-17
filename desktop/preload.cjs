// What the Sterling Mail page may ask of the Mac app: one-click connect for the agents installed here
// (agents.mjs), Draft for me with Claude Code (claude.mjs) and being the default email app. main.mjs answers only pages from the
// app's own address. Sandboxed preloads must be CommonJS.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sterlingDesktop", {
  platform: process.platform,
  openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
  setBadge: (count) => ipcRenderer.invoke("app:setBadge", count),
  app: {
    retry: () => ipcRenderer.invoke("app:retry"),
    changeServer: () => ipcRenderer.invoke("app:changeServer"),
  },
  agents: {
    status: () => ipcRenderer.invoke("agents:status"),
    install: (id, token) => ipcRenderer.invoke("agents:install", id, token || ""),
    remove: (id) => ipcRenderer.invoke("agents:remove", id),
  },
  // Draft for me with Claude Code on this Mac (cli/claude-code.mjs, copied in as claude-code.mjs).
  claude: {
    status: () => ipcRenderer.invoke("sm-claude-status"),
    draft: (req) => ipcRenderer.invoke("sm-claude-draft", req),
  },
  // Settings → Inbox → Email links: this app as the Mac's default email app (UI.12).
  mail: {
    isDefault: () => ipcRenderer.invoke("mail:isDefault"),
    makeDefault: () => ipcRenderer.invoke("mail:makeDefault"),
  },
});
