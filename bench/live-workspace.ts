// End-to-end timings on a copy of the owner's real workspace.
//
//   node --import tsx bench/live-workspace.ts <label>
//
// Launches the Orvane desktop app (own profile, port 5197) on a backup copy of
// .orvane (workspace, visuals, run logs, checkpoints), so the real canvas,
// apps and saved Git workspaces load. Session transcripts are the real
// ~/.claude and ~/.codex folders, which the server only reads. Requests are
// timed from inside the app window while frame gaps are recorded there.
import { _electron as electron } from "@playwright/test";
import Database from "better-sqlite3";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const label = process.argv[2] || "run";
const source = resolve(".orvane");
const data = await mkdtemp(join(tmpdir(), "orvane-live-"));
for (const name of ["workspace.sqlite", "claude-visuals.sqlite"]) {
  const db = new Database(join(source, name), { readonly: true, fileMustExist: true });
  await db.backup(join(data, name));
  db.close();
}
for (const name of ["agent-runs", "checkpoints"])
  if (existsSync(join(source, name))) await cp(join(source, name), join(data, name), { recursive: true });

const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const app = await electron.launch({
  args: ["electron/main.mjs"],
  env: { ...env, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_PORT: "5197", ORVANE_USER_DATA: join(data, "profile") },
});
try {
  const page = await app.firstWindow();
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  const apps = await page.locator("[data-app-id], .app-window, .canvas-app").count();
  await page.waitForTimeout(8000); // let the workspace's own startup work settle
  await page.evaluate("window.__name = (f) => f"); // tsx keepNames helper
  const result = await page.evaluate(async () => {
    const post = async (url: string, body: unknown) => {
      const t = performance.now();
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const text = await r.text();
      return { ms: Math.round(performance.now() - t), size: text.length, ok: r.ok, json: () => JSON.parse(text) };
    };
    // Frame gaps over the whole probe window.
    let last = performance.now(), worst = 0, frames = 0, running = true;
    const tick = (now: number) => { worst = Math.max(worst, now - last); last = now; frames++; if (running) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const out: Record<string, unknown> = {};
    const full = await post("/__orvane/agents/sessions", {});
    const list = full.json();
    out.sessionsFull = { ms: full.ms, size: full.size, count: list.sessions.length };
    const since = await post("/__orvane/agents/sessions", { since: list.revision });
    out.sessionsSince = { ms: since.ms, size: since.size };
    const big = [...list.sessions].sort((a: any, b: any) => b.bytes - a.bytes).slice(0, 4);
    const spaces = (await post("/__orvane/git/git_workspace_list", {})).json() as { id: string; name: string }[];
    const history = (id: string) => post("/__orvane/git/git_history", { workspaceId: id, limit: 150 });
    out.git = [];
    for (const w of spaces) {
      const times = [];
      for (let i = 0; i < 3; i++) times.push((await history(w.id)).ms);
      (out.git as unknown[]).push({ name: w.name, ms: times });
    }
    // Largest chat, cold, with Git history and a revision check alongside.
    const read = (key: string) => post("/__orvane/agents/read", { key });
    const [cold, ...side] = await Promise.all([
      read(big[0].key),
      ...spaces.slice(0, 1).map((w) => history(w.id)),
    ]);
    out.biggest = { mib: +(big[0].bytes / 1048576).toFixed(1), coldMs: cold.ms, size: cold.size, gitAlongsideMs: side.map((s) => s.ms) };
    out.biggestWarm = (await read(big[0].key)).ms;
    out.others = [];
    for (const s of big.slice(1)) (out.others as unknown[]).push({ mib: +(s.bytes / 1048576).toFixed(1), coldMs: (await read(s.key)).ms });
    running = false;
    out.frames = { count: frames, worstGapMs: Math.round(worst) };
    return out;
  });
  const report = { label, apps, ...result };
  console.log(JSON.stringify(report, null, 1));
  await writeFile(join(tmpdir(), `orvane-live-${label}.json`), JSON.stringify(report, null, 1));
} finally {
  await app.close();
}
