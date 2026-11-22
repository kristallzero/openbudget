const { contextBridge, ipcRenderer } = require("electron");

function option(name) {
  const prefix = "--openbudget-" + name + "=";
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

contextBridge.exposeInMainWorld("openbudgetDesktop", {
  defaultServer: option("default-server"),
  version: option("version"),
  request: (request) => ipcRenderer.invoke("openbudget:request", request),
  status: () => ipcRenderer.invoke("openbudget:status"),
  sync: () => ipcRenderer.invoke("openbudget:sync"),
  checkUpdate: (manual) => ipcRenderer.invoke("openbudget:check-update", manual),
  openRelease: (version) => ipcRenderer.invoke("openbudget:open-release", version),
  mergePreview: () => ipcRenderer.invoke("openbudget:merge-preview"),
  merge: (choice) => ipcRenderer.invoke("openbudget:merge", choice),
  resolve: (id, action) => ipcRenderer.invoke("openbudget:resolve", id, action),
  onStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("openbudget:status-changed", listener);
    return () => ipcRenderer.removeListener("openbudget:status-changed", listener);
  },
});
