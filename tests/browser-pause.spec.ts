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

// A service worker serves every tab of its site in the partition. Pausing an
// unseen tab used to pause that worker too, so another tab of the same site
// stayed blank and loading (Pinterest: head half parsed, no body). The unseen
// tab's own dedicated worker is still paused.
test("an unseen page does not pause the service worker other tabs of its site use", async ({}, info) => {
  test.setTimeout(180_000);
  const workerTicks: Record<string, number> = {};
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname === "/sw.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(`self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("fetch", (e) => e.respondWith(fetch(e.request)));`);
    }
    if (url.pathname === "/app.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(`if (navigator.serviceWorker.controller) {
  document.title = "Worker fixture " + location.search.slice(1);
  new Worker("/worker.js", { name: location.search.slice(1) });
}`);
    }
    if (url.pathname === "/worker.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(`setInterval(() => fetch("/tick?" + self.name), 100)`);
    }
    if (url.pathname === "/tick") {
      workerTicks[url.search.slice(1)] = (workerTicks[url.search.slice(1)] ?? 0) + 1;
      return res.end();
    }
    // A script in the head, like Pinterest's: the parser waits for it.
    res.setHeader("content-type", "text/html");
    res.end(`<title>Worker setup</title><script src="/app.js"></script>
<body><script>
if (!navigator.serviceWorker.controller)
  navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => location.reload());
</script></body>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const data = info.outputPath("data");
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const app = await electron.launch({
    args: ["electron/main.mjs"],
    env: { ...env, ORVANE_PORT: "5233", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile") },
  });
  try {
    const page = await app.firstWindow();
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    await page.evaluate(() => localStorage.setItem("orvane.browser.pauseAfterMs", "200"));
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Browser", exact: true }).click();
    const browser = page.locator(".browser-view");
    const address = browser.getByRole("textbox", { name: "Address" });
    const go = async (url: string) => {
      await address.fill(url);
      await address.focus();
      await page.keyboard.press("Enter");
    };
    await go(`${origin}/?a`);
    await expect(browser.locator(".browser-tab.active")).toContainText("Worker fixture a", { timeout: 20_000 });
    await expect.poll(() => workerTicks.a ?? 0, { timeout: 15_000 }).toBeGreaterThan(5);

    // A new tab hides the first one, which is paused with its own worker.
    await browser.getByRole("button", { name: "New tab", exact: true }).click();
    const pausedA = () =>
      app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().find((c) => c.getType() === "webview" && c.getURL().endsWith("/?a"))!.debugger.isAttached(),
      );
    await expect.poll(pausedA, { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(1500); // auto-attached workers are paused by now
    const ticksA = workerTicks.a;
    await page.waitForTimeout(1000);
    expect(workerTicks.a - ticksA).toBe(0);

    // Another tab of the same site still loads through the shared worker.
    await go(`${origin}/?b`);
    await expect(browser.locator(".browser-tab.active")).toContainText("Worker fixture b", { timeout: 15_000 });
    await expect.poll(() => workerTicks.b ?? 0, { timeout: 10_000 }).toBeGreaterThan(5);
    expect(await pausedA()).toBe(true);
    expect(workerTicks.a - ticksA).toBe(0);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});
