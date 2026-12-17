// The first-run window (setup.html) asks main.mjs to check an address; nothing else. Sandboxed
// preloads must be CommonJS.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("serverSetup", {
  info: () => ipcRenderer.invoke("setup:info"),
  connect: (address) => ipcRenderer.invoke("setup:connect", String(address || "")),
});
