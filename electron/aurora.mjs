// Aurora Editor in its own window. Aurora is a separate project (a Vue app
// plus a local media server). Orvane starts its servers when they are not
// already running and opens it in a frameless window of its own, never on the
// canvas: a playing Aurora in a <webview> halved the canvas pan rate in
// measurements, while a separate window left both at 60 fps.
import { BrowserWindow, ipcMain, screen, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_DIR = "C:/Users/Moon/Documents/CodingProjects/Web/Vue/aurora-editor";

export function setupAurora({ root, isOrvane, parentDisplay }) {
  const dir = process.env.ORVANE_AURORA_DIR || DEFAULT_DIR;
  // Orvane itself serves on 5173, Aurora's own launcher's port, so Aurora's
  // editor gets a port of its own here. The media server keeps Aurora's 5174
  // (its Vite proxy points there).
  const editorPort = Number(process.env.ORVANE_AURORA_PORT || 5181);
  const mediaPort = 5174;
  const editorUrl = `http://localhost:${editorPort}`;
  const children = [];
  let window;
  let opening;

  const ok = async (url, pattern) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      return response.ok && pattern.test(await response.text());
    } catch {
      return false;
    }
  };
  const services = [
    { name: "media-server", url: `http://127.0.0.1:${mediaPort}/api/health`, pattern: /"ok"\s*:\s*true/, args: ["server/src/index.ts"] },
    { name: "editor", url: `${editorUrl}/@vite/client`, pattern: /vite/, args: ["node_modules/vite/bin/vite.js", "--host", "localhost", "--port", String(editorPort), "--strictPort"] },
  ];

  async function ensureServers() {
    if (!existsSync(join(dir, "node_modules/vite/bin/vite.js")))
      throw Error(`Aurora Editor was not found at ${dir} (or pnpm install has not been run there).`);
    const logs = join(tmpdir(), "AuroraEditor");
    mkdirSync(logs, { recursive: true });
    for (const service of services) {
      if (await ok(service.url, service.pattern)) continue;
      const log = openSync(join(logs, `orvane-${service.name}.log`), "a");
      const child = spawn(process.env.ORVANE_NODE || "node", service.args, {
        cwd: dir,
        stdio: ["ignore", log, log],
        windowsHide: true,
      });
      children.push(child);
      child.on("exit", () => children.splice(children.indexOf(child), 1));
    }
    const deadline = Date.now() + 60000;
    for (const service of services) {
      while (!(await ok(service.url, service.pattern))) {
        if (Date.now() > deadline) throw Error(`Aurora's ${service.name} did not start; see %TEMP%\\AuroraEditor.`);
        await new Promise((done) => setTimeout(done, 300));
      }
    }
  }

  function createWindow() {
    const display = parentDisplay() || screen.getPrimaryDisplay();
    const area = display.workArea;
    const width = Math.min(1600, area.width), height = Math.min(960, area.height);
    const win = new BrowserWindow({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
      minWidth: 1080,
      minHeight: 640,
      title: "Aurora Editor",
      // Aurora's own app background, so nothing flashes light while loading.
      backgroundColor: "#090a0d",
      // No system title bar: Aurora's top bar carries the drag area and the
      // window buttons, in Aurora's palette.
      frame: false,
      show: false,
      webPreferences: {
        preload: join(root, "electron/aurora-preload.cjs"),
        partition: "persist:aurora",
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const sendMaximized = () => win.webContents.send("aurora:window-maximized", win.isMaximized());
    win.on("maximize", sendMaximized);
    win.on("unmaximize", sendMaximized);
    win.once("ready-to-show", () => { win.maximize(); win.show(); });
    win.on("closed", () => { if (window === win) window = undefined; });
    // Aurora stays on its own origin; other addresses open in the system browser.
    const own = (url) => url.startsWith(editorUrl + "/") || url === editorUrl;
    win.webContents.on("will-navigate", (event, url) => {
      if (own(url)) return;
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url) && !own(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    void win.loadURL(editorUrl);
    return win;
  }

  async function open() {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return { ok: true };
    }
    opening ||= (async () => {
      try {
        await ensureServers();
        window = createWindow();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        opening = undefined;
      }
    })();
    return opening;
  }

  // Requests from Orvane's own page only.
  ipcMain.handle("orvane:aurora-open", (event) => {
    if (event.sender.getType() !== "window" || !isOrvane(event.senderFrame?.url || "")) return { ok: false, error: "Not allowed" };
    return open();
  });

  // Window buttons from Aurora's page, only from the Aurora window.
  const auroraWindow = (event) =>
    window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame
      ? window : undefined;
  ipcMain.handle("aurora:window-minimize", (event) => auroraWindow(event)?.minimize());
  ipcMain.handle("aurora:window-close", (event) => auroraWindow(event)?.close());
  ipcMain.handle("aurora:window-maximized", (event) => auroraWindow(event)?.isMaximized() ?? false);
  ipcMain.handle("aurora:window-toggle-maximize", (event) => {
    const win = auroraWindow(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  // Same as Orvane's own window: a maximized frameless window grabbed by its
  // top bar is restored under the cursor (Windows only).
  let drag;
  ipcMain.on("aurora:window-drag", (event, phase) => {
    const win = auroraWindow(event);
    if (!win || process.platform !== "win32") return;
    if (phase === "end") drag = undefined;
    else if (phase === "start" && win.isMaximized()) {
      drag = { start: screen.getCursorScreenPoint(), bounds: win.getBounds(), normal: win.getNormalBounds(), restored: false };
    } else if (phase === "move" && drag) {
      const cursor = screen.getCursorScreenPoint();
      const dx = cursor.x - drag.start.x, dy = cursor.y - drag.start.y;
      if (!drag.restored && Math.hypot(dx, dy) < 5) return;
      const x = drag.bounds.x + dx, y = drag.bounds.y + dy;
      if (drag.restored) win.setPosition(x, y);
      else {
        drag.restored = true;
        win.unmaximize();
        win.setBounds({ ...drag.normal, x, y });
      }
    }
  });

  return {
    open,
    /** Stops only the Aurora servers Orvane started itself. */
    stop() {
      for (const child of [...children]) child.kill();
    },
  };
}
