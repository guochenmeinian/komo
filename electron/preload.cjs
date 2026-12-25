const { contextBridge, ipcRenderer, webUtils } = require("electron");

const call = async (name, ...args) => {
  const r = await ipcRenderer.invoke("komo:call", name, args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
contextBridge.exposeInMainWorld("komo", {
  platform: process.platform,
  call,
  pathForFile: (file) => webUtils.getPathForFile(file),
  on: (listener) => { ipcRenderer.on("komo:event", (_e, event) => listener(event)); },
});
