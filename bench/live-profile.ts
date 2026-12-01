// Profiles startup and idle on a copy of the owner's real workspace.
//
//   node --import tsx bench/live-profile.ts [idleSeconds]
//
// Same isolation as live-workspace.ts: own profile and port, a backup copy
// of .orvane; transcripts and repositories are only read. Records the
// renderer's CPU profile, long tasks and every app request with its time.
import { _electron as electron } from "@playwright/test";
import Database from "better-sqlite3";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const idle = Number(process.argv[2] || 30);
const source = resolve(".orvane");
// DATA=<dir> reuses a copy from an earlier run (a restart).
const reuse = process.env.DATA && existsSync(join(process.env.DATA, "workspace.sqlite"));
const data = process.env.DATA || await mkdtemp(join(tmpdir(), "orvane-profile-"));
await mkdir(data, { recursive: true });
if (!reuse) for (const name of ["workspace.sqlite", "claude-visuals.sqlite"]) {
  const db = new Database(join(source, name), { readonly: true, fileMustExist: true });
  await db.backup(join(data, name));
  db.close();
}
if (!reuse) for (const name of ["agent-runs", "checkpoints"])
  if (existsSync(join(source, name))) await cp(join(source, name), join(data, name), { recursive: true });

const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const serverEnv = { ...env, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data };
// SERVER_PROF=<dir>: run the server here with --cpu-prof; the desktop app
// attaches to it, and closing its stdin lets it exit and write the profile.
let server: ChildProcess | undefined;
if (process.env.SERVER_PROF) {
  server = spawn(process.execPath, ["--cpu-prof", `--cpu-prof-dir=${process.env.SERVER_PROF}`, "electron/server.mjs", "5198", String(process.pid)], { env: serverEnv, stdio: ["pipe", "ignore", "inherit"] });
  for (let i = 0; i < 200; i++) {
    if (await fetch("http://localhost:5198/").then(() => true, () => false)) break;
    await new Promise((done) => setTimeout(done, 300));
  }
}
const app = await electron.launch({
  args: ["electron/main.mjs"],
  env: { ...serverEnv, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_PORT: "5198", ORVANE_USER_DATA: join(data, "profile") },
});
try {
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
  await cdp.send("Profiler.start");
  const requests: { path: string; ms: number; size: number; phase: string; at?: number }[] = [];
  let started = Date.now();
  let phase = "startup";
  page.on("requestfinished", async (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/__orvane") && !url.pathname.startsWith("/api")) return;
    const t = request.timing();
    const size = (await request.sizes().catch(() => ({ responseBodySize: 0 }))).responseBodySize;
    requests.push({ path: url.pathname, ms: Math.round(t.responseEnd), size, phase, at: Math.round(t.startTime - started) } as any);
  });
  await page.addInitScript(() => {
    (window as any).__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) (window as any).__long.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) });
    }).observe({ type: "longtask", buffered: true });
  });
  started = Date.now();
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  const readyMs = Date.now() - started;
  await page.waitForTimeout(5000);
  phase = "idle";
  await page.waitForTimeout(idle * 1000);
  const { profile } = await cdp.send("Profiler.stop");
  const long = await page.evaluate("window.__long || []").catch(() => []);

  // Self time per function, renderer.
  const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
  const self = new Map<string, number>();
  profile.samples!.forEach((id: number, i: number) => {
    const n: any = byId.get(id);
    const f = n.callFrame;
    const key = `${f.functionName || "(anon)"} ${f.url.split("/").slice(-2).join("/").split("?")[0]}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + (profile.timeDeltas![i] || 0));
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${(v / 1000).toFixed(0).padStart(6)} ms  ${k}`);
  // Requests grouped by path and phase.
  const groups = new Map<string, { n: number; ms: number; max: number; bytes: number }>();
  for (const r of requests) {
    const key = `${r.phase.padEnd(7)} ${r.path}`;
    const g = groups.get(key) || { n: 0, ms: 0, max: 0, bytes: 0 };
    g.n++; g.ms += r.ms; g.max = Math.max(g.max, r.ms); g.bytes += r.size;
    groups.set(key, g);
  }
  const reqs = [...groups].sort((a, b) => b[1].ms - a[1].ms).map(([k, g]) =>
    `${k.padEnd(60)} n=${String(g.n).padStart(3)} total=${String(g.ms).padStart(6)}ms max=${String(g.max).padStart(5)}ms ${(g.bytes / 1024).toFixed(0)}KiB`);
  const timeline = requests.filter((r) => r.ms > 300).sort((a, b) => a.at! - b.at!).map((r) => `${String(r.at).padStart(6)}ms -> ${String(r.at! + r.ms).padStart(6)}ms  ${r.path}`);
  const report = ["TIMELINE (>300ms, from launch):", ...timeline, "", `ready ${readyMs} ms, idle window ${idle}s`, "", "LONG TASKS (>50ms):", JSON.stringify(long), "", "REQUESTS:", ...reqs, "", "RENDERER SELF TIME:", ...top].join("\n");
  console.log(report);
  await writeFile(join(tmpdir(), "orvane-live-profile.txt"), report);
  await writeFile(join(tmpdir(), "orvane-live-profile.cpuprofile"), JSON.stringify(profile));
} finally {
  await app.close();
  if (server) {
    const exited = new Promise((done) => server!.once("exit", done));
    server.stdin!.end();
    await Promise.race([exited, new Promise((done) => setTimeout(done, 15000))]);
  }
}
