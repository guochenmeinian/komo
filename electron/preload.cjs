const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("komo", {
  connect: (receive) => {
    ipcRenderer.on("komo:update", (_event, update) => receive(update));
    ipcRenderer.send("komo:subscribe");
  },
  platform: process.platform,
  send: (text) => ipcRenderer.invoke("komo:send", text),
  approve: (id, answer) => ipcRenderer.invoke("komo:approve", id, answer),
  setMode: (mode) => ipcRenderer.invoke("komo:setMode", mode),
  newSession: () => ipcRenderer.invoke("komo:newSession"),
  openSession: (id) => ipcRenderer.invoke("komo:openSession", id),
  trashSession: (id) => ipcRenderer.invoke("komo:trashSession", id),
  compact: () => ipcRenderer.invoke("komo:compact"),
  cancelTask: (id) => ipcRenderer.invoke("komo:cancelTask", id),
  listFiles: () => ipcRenderer.invoke("komo:listFiles"),
  previewFile: (path) => ipcRenderer.invoke("komo:previewFile", path),
  revealFile: (path) => ipcRenderer.invoke("komo:revealFile", path),
  setNotifications: (enabled) => ipcRenderer.invoke("komo:setNotifications", enabled),
});
