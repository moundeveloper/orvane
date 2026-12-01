// Idle cost, canvas interaction and memory on a copy of the owner's workspace.
//
//   [DATA=<dir>] node --import tsx bench/live-idle.ts [idleSeconds]
//
// Same isolation as live-profile.ts. Reports per-process CPU and memory
// (Electron's app metrics: window, GPU, Browser pages), every request made
// while idle, the renderer's busiest functions while idle, and frame gaps
// while panning and zooming the canvas with mouse input.
import { _electron as electron } from "@playwright/test";
import Database from "better-sqlite3";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const idle = Number(process.argv[2] || 60);
const source = resolve(".orvane");
const reuse = process.env.DATA && existsSync(join(process.env.DATA, "workspace.sqlite"));
const data = process.env.DATA || (await mkdtemp(join(tmpdir(), "orvane-idle-")));
await mkdir(data, { recursive: true });
if (!reuse) {
  for (const name of ["workspace.sqlite", "claude-visuals.sqlite"]) {
    const db = new Database(join(source, name), { readonly: true, fileMustExist: true });
    await db.backup(join(data, name));
    db.close();
  }
  for (const name of ["agent-runs", "checkpoints"])
    if (existsSync(join(source, name))) await cp(join(source, name), join(data, name), { recursive: true });
}
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const app = await electron.launch({
  args: ["electron/main.mjs"],
  env: { ...env, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_PORT: "5198", ORVANE_USER_DATA: join(data, "profile") },
});
const metrics = () =>
  app.evaluate(({ app, webContents }) => {
    // Which page each renderer process shows (main window, Browser pages, frames).
    const pages = new Map<number, string[]>();
    for (const contents of webContents.getAllWebContents()) {
      try {
        const pid = contents.getOSProcessId();
        const url = contents.getURL();
        const label = `${contents.getType()}:${url.replace(/^(https?:\/\/[^/]+).*$/, "$1").slice(0, 60)}${contents.isAudioMuted?.() ? "" : ""}`;
        pages.set(pid, [...(pages.get(pid) || []), label]);
      } catch {}
    }
    return app.getAppMetrics().map((m) => ({ type: m.type, name: (pages.get(m.pid) || [m.name || m.serviceName || ""]).join(", "), pid: m.pid, cpu: m.cpu.cumulativeCPUUsage ?? 0, mem: m.memory.workingSetSize }));
  });
try {
  const page = await app.firstWindow();
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(15_000); // startup work settles
  const requests = new Map<string, { n: number; bytes: number; ms: number }>();
  let recording = false;
  page.on("requestfinished", async (request) => {
    if (!recording) return;
    const url = new URL(request.url());
    const key = url.origin === new URL(page.url()).origin ? url.pathname : `${url.host} (Browser page)`;
    const sizes = await request.sizes().catch(() => ({ responseBodySize: 0 }));
    const entry = requests.get(key) || { n: 0, bytes: 0, ms: 0 };
    entry.n++; entry.bytes += sizes.responseBodySize; entry.ms += request.timing().responseEnd;
    requests.set(key, entry);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
  // WORKLOAD="<command>": run it during the window (what an agent does).
  let workload: import("node:child_process").ChildProcess | undefined;
  if (process.env.WORKLOAD) {
    const { spawn } = await import("node:child_process");
    workload = spawn(process.env.WORKLOAD, { shell: true, stdio: "ignore", cwd: process.cwd() });
  }
  const before = await metrics();
  recording = true;
  await cdp.send("Profiler.start");
  await page.waitForTimeout(idle * 1000);
  const { profile } = await cdp.send("Profiler.stop");
  recording = false;
  if (workload) {
    const { execSync } = await import("node:child_process");
    try { execSync(`taskkill /pid ${workload.pid} /T /F`, { stdio: "ignore" }); } catch {}
  }
  const after = await metrics();

  // CPU seconds per process over the idle window.
  const cpu = after.map((m) => {
    const b = before.find((x) => x.pid === m.pid);
    return { ...m, cpuSeconds: b ? +(m.cpu - b.cpu).toFixed(2) : null, memMB: Math.round(m.mem / 1024) };
  }).sort((a, b) => (b.cpuSeconds ?? 0) - (a.cpuSeconds ?? 0));

  const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
  const self = new Map<string, number>();
  profile.samples!.forEach((id: number, i: number) => {
    const f = (byId.get(id) as any).callFrame;
    const key = `${f.functionName || "(anon)"} ${f.url.split("/").pop()?.split("?")[0]}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + (profile.timeDeltas![i] || 0));
  });
  const top = [...self].filter(([k]) => !/^\((idle|program)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 25)
    .map(([k, v]) => `${(v / 1000).toFixed(0).padStart(6)} ms  ${k}`);
  const busy = [...self].filter(([k]) => !/^\(idle\)/.test(k)).reduce((s, [, v]) => s + v, 0) / 1000;

  // Pan and zoom with mouse input over the canvas, recording frame gaps.
  await page.evaluate("window.__name = (f) => f");
  const box = await page.locator("main.workspace").boundingBox();
  const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
  await page.evaluate(() => {
    const w = window as any;
    w.__gaps = []; w.__long = [];
    let last = performance.now();
    const tick = (now: number) => { w.__gaps.push(now - last); last = now; if (w.__run) requestAnimationFrame(tick); };
    w.__run = true; requestAnimationFrame(tick);
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__long.push(Math.round(e.duration)); }).observe({ type: "longtask" });
  });
  const take = () => page.evaluate(() => {
    const w = window as any;
    const gaps: number[] = w.__gaps.slice(1).sort((a: number, b: number) => a - b);
    const pct = (p: number) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0);
    const result = { frames: gaps.length, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), worst: Math.round(gaps.at(-1) ?? 0), over50ms: gaps.filter((g) => g > 50).length, longTasks: w.__long };
    w.__gaps = []; w.__long = [];
    return result;
  });
  await take();
  // Pan: drag with the middle button (pans anywhere).
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  for (let i = 0; i < 60; i++) await page.mouse.move(x + Math.sin(i / 6) * 300, y + Math.cos(i / 6) * 200, { steps: 2 });
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(500);
  const pan = await take();
  // Zoom: Ctrl+wheel out and back in.
  await page.keyboard.down("Control");
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 120); await page.waitForTimeout(30); }
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(30); }
  await page.keyboard.up("Control");
  await page.waitForTimeout(500);
  const zoom = await take();
  const motion = { pan, zoom };

  const report = [
    `IDLE ${idle}s — renderer busy ${busy.toFixed(0)} ms (sampled)`,
    "",
    "CPU SECONDS AND MEMORY PER ELECTRON PROCESS (idle window):",
    ...cpu.map((m) => `  ${String(m.cpuSeconds).padStart(6)} s  ${String(m.memMB).padStart(5)} MB  ${m.type} ${m.name}`),
    "",
    "REQUESTS WHILE IDLE:",
    ...[...requests].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => `  n=${String(v.n).padStart(4)} ${(v.bytes / 1024).toFixed(0).padStart(6)} KiB  ${Math.round(v.ms / v.n).toString().padStart(5)} ms avg  ${k}`),
    "",
    "RENDERER BUSIEST FUNCTIONS WHILE IDLE:",
    ...top,
    "",
    "CANVAS PAN + ZOOM:",
    JSON.stringify(motion),
  ].join("\n");
  console.log(report);
  await writeFile(join(tmpdir(), "orvane-live-idle.txt"), report);
} finally {
  await app.close();
}
