// Aurora Editor's window only: the window buttons Aurora's own top bar draws
// (the window has no system title bar). Nothing else of Orvane is exposed.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("auroraDesktop", {
  frameless: true,
  minimizeWindow: () => ipcRenderer.invoke("aurora:window-minimize"),
  closeWindow: () => ipcRenderer.invoke("aurora:window-close"),
  isWindowMaximized: () => ipcRenderer.invoke("aurora:window-maximized"),
  toggleWindowMaximized: () => ipcRenderer.invoke("aurora:window-toggle-maximize"),
  onWindowMaximized(callback) {
    const listener = (_event, maximized) => callback(maximized);
    ipcRenderer.on("aurora:window-maximized", listener);
    return () => ipcRenderer.removeListener("aurora:window-maximized", listener);
  },
  canRestoreByDrag: process.platform === "win32",
  dragWindow: (phase) => ipcRenderer.send("aurora:window-drag", phase),
});
