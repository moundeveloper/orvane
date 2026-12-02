import { test, expect, _electron as electron } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

// The desktop shell records a short Chromium trace of the window with
// invalidation tracking, and bench/read-perf-trace.mjs names the change that
// caused the style passes. Automatic traces stay off outside the owner's
// workspace (tests and bench copies set ORVANE_DATA_DIR).
test("a window trace records which change caused style recalcs", async ({}, info) => {
  test.setTimeout(120_000);
  const data = info.outputPath("data");
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
  delete env.ORVANE_PERF_TRACE;
  const app = await electron.launch({
    args: ["electron/main.mjs"],
    env: { ...env, ORVANE_PORT: "5234", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile") },
  });
  try {
    const page = await app.firstWindow();
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    type Desktop = { perfTrace(seconds: number, reason: string, auto: boolean): Promise<string | null> };
    const call = (auto: boolean) => page.evaluate((auto) => (window as unknown as { orvaneDesktop: Desktop }).orvaneDesktop.perfTrace(2, "spec", auto), auto);

    expect(await call(true)).toBeNull();

    // A class toggled on the workspace while the trace records.
    await page.evaluate(() => {
      const main = document.querySelector("main.workspace") as HTMLElement;
      let n = 0;
      const id = setInterval(() => {
        main.classList.toggle("perf-trace-probe");
        void main.offsetHeight;
        if (++n > 40) clearInterval(id);
      }, 50);
    });
    const file = await call(false);
    expect(file).toBeTruthy();
    expect(existsSync(file!)).toBe(true);
    const meta = JSON.parse(readFileSync(`${file!.slice(0, -5)}.meta.json`, "utf8"));
    expect(meta.reason).toBe("spec");
    const pid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId());
    expect(meta.rendererPid).toBe(pid);

    const summary = execFileSync(process.execPath, ["bench/read-perf-trace.mjs", file!], { encoding: "utf8" });
    expect(summary).toMatch(/Style recalcs: [1-9]/);
    expect(summary).toMatch(/Scheduled style invalidations[\s\S]*attr \[class\] on MAIN class='[^']*perf-trace-probe/);
  } finally {
    await app.close();
  }
});
