import { test, expect, _electron as electron } from "@playwright/test";
import { createServer, type Server } from "node:http";

// An unseen Browser page is paused through the debugger. Cross-site iframes
// (ads, embeds) run in other processes and CSS animations on the compositor,
// so they must be paused too, and everything resumes when the page is seen.
test("an unseen page pauses its cross-site iframes and animations too", async ({}, info) => {
  test.setTimeout(180_000);
  const ticks = { main: 0, frame: 0 };
  let animationTime = -1;
  const listen = (handler: Parameters<typeof createServer>[1]) =>
    new Promise<{ server: Server; port: number }>((done) => {
      const server = createServer(handler);
      server.listen(0, "127.0.0.1", () => done({ server, port: (server.address() as { port: number }).port }));
    });
  // The iframe is served from "localhost", another site than "127.0.0.1".
  const frame = await listen((req, res) => {
    if (req.url?.startsWith("/tick")) {
      ticks.frame++;
      return res.end();
    }
    res.setHeader("content-type", "text/html");
    res.end(`<script>setInterval(() => fetch("/tick"), 100)</script>`);
  });
  const site = await listen((req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname === "/tick") {
      ticks.main++;
      animationTime = Number(url.searchParams.get("t"));
      return res.end();
    }
    res.setHeader("content-type", "text/html");
    res.end(`<title>Pause fixture</title>
<style>@keyframes spin { to { transform: rotate(360deg) } } #s { width: 40px; height: 40px; background: #6f8998; animation: spin 2s linear infinite }</style>
<div id="s"></div>
<iframe src="http://localhost:${frame.port}/"></iframe>
<script>setInterval(() => fetch("/tick?t=" + Math.round(document.getAnimations()[0]?.currentTime ?? -1)), 100)</script>`);
  });
  const data = info.outputPath("data");
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const app = await electron.launch({
    args: ["electron/main.mjs"],
    env: { ...env, ORVANE_PORT: "5233", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile") },
  });
  try {
    const page = await app.firstWindow();
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Browser", exact: true }).click();
    const browser = page.locator(".browser-view");
    const address = browser.getByRole("textbox", { name: "Address" });
    await address.fill(`http://127.0.0.1:${site.port}/`);
    await address.focus();
    await page.keyboard.press("Enter");
    await expect(browser.locator(".browser-tab").first()).toContainText("Pause fixture", { timeout: 20_000 });
    await expect.poll(() => ticks.frame, { timeout: 15_000 }).toBeGreaterThan(5);
    await expect.poll(() => animationTime, { timeout: 15_000 }).toBeGreaterThan(0);

    // Pan the page off screen (middle-drag pans from anywhere): it is unseen.
    const box = (await page.locator("main.workspace").boundingBox())!;
    // Drags start on empty canvas: over the page they would reach the page.
    const pan = async (fromX: number, dx: number) => {
      await page.mouse.move(fromX, box.y + box.height * 0.6);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(fromX + dx, box.y + box.height * 0.6, { steps: 20 });
      await page.mouse.up({ button: "middle" });
    };
    await pan(box.x + 60, box.width * 0.9);
    await page.waitForTimeout(4000); // pauses 1.5 s after it stops being seen
    expect(await page.evaluate(() => document.querySelector("webview")!.getBoundingClientRect().left)).toBeGreaterThan(box.x + box.width);
    const paused = { ...ticks };
    const frozen = await app.evaluate(async ({ webContents }) => {
      const guest = webContents.getAllWebContents().find((c) => c.getType() === "webview")!;
      return guest.debugger.isAttached();
    });
    await page.waitForTimeout(2000);
    expect(frozen).toBe(true);
    expect({ main: ticks.main - paused.main, frame: ticks.frame - paused.frame }).toEqual({ main: 0, frame: 0 });

    // Seen again: the page, its iframe and its animation all run again.
    await pan(box.x + box.width * 0.95, -box.width * 0.9);
    const resumed = { ...ticks };
    await expect.poll(() => ticks.frame - resumed.frame, { timeout: 15_000 }).toBeGreaterThan(5);
    await expect.poll(() => ticks.main - resumed.main, { timeout: 15_000 }).toBeGreaterThan(5);
    const before = animationTime;
    await expect.poll(() => animationTime, { timeout: 10_000 }).not.toBe(before);
  } finally {
    await app.close();
    site.server.close();
    frame.server.close();
  }
});
