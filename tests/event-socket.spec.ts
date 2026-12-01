import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./fixtures";

// Chromium opens at most six HTTP/1.1 connections per origin. Live streams
// (folder watches, UI Maker, Comp, agent runs) share one WebSocket instead,
// so however many are open, ordinary requests still go through.
test("many live streams share one socket and leave requests free", async ({ page, context }) => {
  test.setTimeout(90_000);
  // The long path: watching a Windows 8.3 short path trips a libuv assertion.
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "orvane-event-socket-")));
  const folders = Array.from({ length: 10 }, (_, i) => join(root, `folder-${i}`));
  await Promise.all(folders.map((folder) => mkdir(folder)));
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    const streams: string[] = [], sockets: string[] = [];
    cdp.on("Network.responseReceived", (e: any) => { if (e.response.mimeType === "text/event-stream") streams.push(e.response.url); });
    cdp.on("Network.webSocketCreated", (e: any) => sockets.push(new URL(e.url).pathname));
    await page.goto("/");

    await page.evaluate(async (paths) => {
      const { watchFolder } = await import("/src/components/files/explorer.ts");
      const w = window as any;
      w.__changes = [];
      w.__stops = paths.map((path: string, i: number) => watchFolder(path, (names: string[]) => w.__changes.push([i, ...names])));
    }, folders);
    // Every watch is open before the file appears.
    await page.waitForTimeout(1500);
    await writeFile(join(folders[7]!, "fresh.txt"), "x");
    await expect.poll(() => page.evaluate(() => (window as any).__changes), { timeout: 15_000 })
      .toContainEqual([7, "fresh.txt"]);

    // Ten streams are open; a dozen plain requests still complete at once.
    const times = await page.evaluate(() => Promise.all(Array.from({ length: 12 }, async () => {
      const started = performance.now();
      const response = await fetch("/__orvane/files/roots", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      await response.text();
      return performance.now() - started;
    })));
    expect(Math.max(...times)).toBeLessThan(3000);
    expect(streams).toEqual([]);
    expect(sockets.filter((path) => path === "/__orvane/events")).toHaveLength(1);

    // Refused streams fail for good, like EventSource after an error status.
    const refused = await page.evaluate(async () => {
      const { SharedEventSource } = await import("/src/sharedEvents.ts");
      const outcome = (url: string) => new Promise<number>((done) => {
        const source = new SharedEventSource(url);
        source.onerror = () => done(source.readyState);
      });
      return [await outcome("/__orvane/files/watch?path=missing&t=wrong"), await outcome("/__orvane/agents/sessions")];
    });
    expect(refused).toEqual([2, 2]);

    // Stopping every watch lets the socket go.
    await page.evaluate(() => (window as any).__stops.forEach((stop: () => void) => stop()));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
