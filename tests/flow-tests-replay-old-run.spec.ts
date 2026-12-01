import { test, expect, _electron as electron } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Runs saved before steps had labels must still open in Replay instead of
// blanking the Test runs app.
test("Test runs app: Replay opens a run whose steps have no labels", async ({}, info) => {
  test.setTimeout(120_000);
  const data = info.outputPath("data");
  mkdirSync(join(data, "flow-tests"), { recursive: true });
  writeFileSync(
    join(data, "flow-tests", "runs.json"),
    JSON.stringify([
      {
        runId: "20261123T153134-6759", site: "example.com", startedAt: new Date().toISOString(), durationMs: 5250,
        flows: [
          {
            name: "Example heading", status: "failed", durationMs: 5250,
            steps: [
              { step: 1, action: "navigate", ms: 13, ok: true, atMs: 1 },
              { step: 2, action: "expect", ms: 5227, ok: false, atMs: 14 },
            ],
            failed: { step: 2, action: "expect", definition: { action: "expect", selector: "h1" }, error: "h1 was not found", atMs: 5241 },
            page: { url: "https://example.com/", title: "Example Domain", text: "Example" },
            recording: { frames: 0, durationMs: 0, warning: "Recording lost." },
          },
        ],
      },
    ]),
  );
  const env = {
    ...(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>),
    ORVANE_DATA_DIR: data,
    ORVANE_MCP_STATE_DIR: data,
    ORVANE_PORT: "5247",
    ORVANE_USER_DATA: info.outputPath("profile"),
  };
  const app = await electron.launch({ args: ["electron/main.mjs"], env });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Test runs" }).click();
    const ft = page.locator(".ft");
    await expect(ft).toBeVisible();
    await ft.getByRole("tab", { name: "Replay" }).click();
    const replay = ft.locator(".ft-replay");
    await expect(replay.locator(".ft-step")).toHaveCount(2);
    await expect(replay.locator(".ft-step.bad")).toContainText("expect");
    await expect(replay.locator(".ft-detail")).toContainText("h1 was not found");
    await expect(ft.getByRole("tab", { name: "Tests" })).toBeVisible();
    expect(errors.filter((e) => /replace|label/.test(e))).toEqual([]);
  } finally {
    await app.close().catch(() => undefined);
  }
});
