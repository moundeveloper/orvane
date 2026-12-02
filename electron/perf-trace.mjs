// A short Chromium trace of Orvane's own window, recorded when the slow-frame
// recorder (src/perfRecorder.ts) sees the window freezing. The trace includes
// invalidation tracking: for each style recalc and layout it names the change
// that caused it, which the frame log alone cannot. Saved to
// <data>/perf-traces/, newest three kept, one recording at a time. Read them
// with bench/read-perf-trace.mjs.
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.invalidationTracking",
  "disabled-by-default-devtools.timeline.stack",
  "blink",
  "v8.execute",
];
const KEEP = 3;

// Traced through the window's own DevTools protocol: Electron's contentTracing
// writes Perfetto protobuf, this writes the JSON events DevTools and the reader
// use, streamed to the file as they arrive. Skipped while DevTools is attached.
async function record(contents, file, ms) {
  const dbg = contents.debugger;
  if (dbg.isAttached()) throw new Error("DevTools is attached");
  dbg.attach("1.3");
  const out = createWriteStream(file);
  let first = true;
  const done = new Promise((resolve) => {
    const onMessage = (_event, method, params) => {
      if (method === "Tracing.dataCollected") {
        for (const item of params.value) {
          out.write((first ? "[\n" : ",\n") + JSON.stringify(item));
          first = false;
        }
      } else if (method === "Tracing.tracingComplete") {
        dbg.off("message", onMessage);
        resolve();
      }
    };
    dbg.on("message", onMessage);
  });
  try {
    await dbg.sendCommand("Tracing.start", { traceConfig: { includedCategories: CATEGORIES, recordMode: "recordUntilFull" }, transferMode: "ReportEvents" });
    await new Promise((resolve) => setTimeout(resolve, ms));
    await dbg.sendCommand("Tracing.end");
    await done;
  } finally {
    try { dbg.detach(); } catch {}
    await new Promise((resolve) => out.end(first ? "[]" : "\n]", resolve));
  }
}

/** autoAllowed: automatic traces (from the recorder) are recorded only for the
 * owner's workspace, not for tests and bench copies; asked-for ones always are. */
export function setupPerfTrace({ ipcMain, directory, workspaceWindow, autoAllowed }) {
  const folder = join(directory, "perf-traces");
  let busy = false;
  ipcMain.handle("orvane:perf-trace", async (event, seconds, reason, auto) => {
    const window = workspaceWindow(event);
    if (!window || busy || (auto && !autoAllowed)) return null;
    busy = true;
    try {
      const ms = Math.min(15, Math.max(1, Number(seconds) || 6)) * 1000;
      await mkdir(folder, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = join(folder, `trace-${stamp}.json`);
      await record(window.webContents, file, ms);
      // The window's renderer, so the reader can pick its events out of all processes.
      await writeFile(`${file.slice(0, -5)}.meta.json`, JSON.stringify({
        rendererPid: window.webContents.getOSProcessId(),
        seconds: ms / 1000,
        reason: String(reason ?? "").slice(0, 300),
      }));
      const traces = (await readdir(folder)).filter((name) => /^trace-.*\d+Z\.json$/.test(name)).sort();
      for (const old of traces.slice(0, -KEEP)) {
        await rm(join(folder, old), { force: true });
        await rm(join(folder, `${old.slice(0, -5)}.meta.json`), { force: true });
      }
      return file;
    } catch {
      return null;
    } finally {
      busy = false;
    }
  });
}
