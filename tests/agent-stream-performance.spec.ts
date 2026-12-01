import { expect, test } from "./fixtures";
import type { AgentRun } from "../src/agentSessions";

for (const views of [1, 2]) {
  test(`text streaming leaves the session list idle with ${views} visible chat views`, async ({
    page,
  }) => {
    test.setTimeout(150000);
    const updatedAt = 1764000000000;
    const sessions = Array.from({ length: 276 }, (_, i) => ({
      key: "session-" + i,
      sessionId: String(i),
      title: "Replay " + i,
      project: "C:/Example",
      updatedAt,
      bytes: 100,
    }));
    const run: AgentRun = {
      id: "replay",
      key: sessions[0]!.key,
      sessionId: "0",
      provider: "claude",
      folder: "C:/Example",
      status: "running",
      activity: "Working",
      message: "Replay",
      text: "",
      permissions: [],
      activities: Array.from({ length: 45 }, (_, i) => ({
        id: String(i),
        label: "Read",
        kind: "tool",
        status: "completed",
        output: "x".repeat(900),
      })),
    };
    await page.route("**/__orvane/agents/sessions", (route) =>
      route.fulfill({ json: { sessions, runs: [] } }),
    );
    await page.route("**/__orvane/agents/read", (route) =>
      route.fulfill({
        json: {
          session: sessions[0],
          messages: [],
          visuals: [],
          warnings: [],
          before: null,
          ...(route.request().postDataJSON().includeRun ? { run } : {}),
        },
      }),
    );
    await page.addInitScript(() => {
      localStorage.setItem(
        "orvane-host-agents-block",
        JSON.stringify({ active: "session-0" }),
      );
      // Run events arrive over the shared event socket (src/sharedEvents.ts):
      // stand in for it, and replay each update as a stream message.
      class ReplaySocket {
        onopen?: () => void;
        onmessage?: (e: { data: string }) => void;
        onclose?: () => void;
        constructor() {
          setTimeout(() => this.onopen?.());
        }
        send(raw: string) {
          const { op, id } = JSON.parse(raw);
          if (op !== "open") return;
          const deliver = (frame: object) => this.onmessage?.({ data: JSON.stringify({ id, ...frame }) });
          deliver({ kind: "open" });
          Object.assign(window, {
            replayStream: {
              onmessage: (e: MessageEvent) => deliver({ kind: "event", event: "message", data: e.data, lastEventId: "" }),
            },
          });
        }
        close() {}
      }
      const RealSocket = window.WebSocket;
      const Socket = function (url: string | URL, protocols?: string | string[]) {
        return String(url).endsWith("/__orvane/events") ? new ReplaySocket() : new RealSocket(url, protocols);
      } as unknown as typeof WebSocket;
      Object.assign(Socket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, prototype: RealSocket.prototype });
      Object.assign(window, { WebSocket: Socket });
    });
    await page.goto("/host-agents.html", { waitUntil: "domcontentloaded" });
    if (views === 2)
      await page.evaluate(() => {
        const frame = document.createElement("iframe");
        frame.style.cssText =
          "position:fixed;right:0;top:0;width:48vw;height:95vh";
        frame.src = "/host-agents.html";
        document.body.append(frame);
      });
    await expect.poll(() => page.frames().length).toBe(views);
    for (const frame of page.frames()) {
      await expect(frame.locator(".cs-session-list time")).toHaveCount(
        sessions.length,
      );
      await frame.waitForFunction(() => "replayStream" in window);
    }
    const samples = await Promise.all(
      page.frames().map((frame) =>
        frame.evaluate(
          async ({ run, updatedAt }) => {
            const source = (
              window as unknown as {
                replayStream: { onmessage: (e: MessageEvent) => void };
              }
            ).replayStream;
            // Count only work scheduled by each text update. A regular session-list
            // poll or a midnight date refresh can legitimately render rows.
            let streaming = false;
            const original = Date.prototype.toISOString;
            const fetch = window.fetch;
            let checkpoints = 0;
            window.fetch = (input, init) => {
              if (streaming && String(input).endsWith("/agents/checkpoints"))
                checkpoints++;
              return fetch(input, init);
            };
            let rows = 0;
            Date.prototype.toISOString = function () {
              if (streaming && this.valueOf() === updatedAt) rows++;
              return original.call(this);
            };
            const gaps: number[] = [];
            try {
              for (let i = 0; i < 12; i++) {
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() => resolve()),
                );
                const start = performance.now();
                run.text += " some text";
                streaming = true;
                source.onmessage(
                  new MessageEvent("message", { data: JSON.stringify(run) }),
                );
                await Promise.resolve();
                streaming = false;
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() => resolve()),
                );
                gaps.push(performance.now() - start);
              }
            } finally {
              Date.prototype.toISOString = original;
              window.fetch = fetch;
            }
            return {
              rows,
              checkpoints,
              medianFrameMs: Math.round(gaps.sort((a, b) => a - b)[5]!),
            };
          },
          { run, updatedAt },
        ),
      ),
    );
    console.log("Streaming replay", { views, samples });
    for (const frame of page.frames())
      await expect(frame.locator(".cs-live").last()).toContainText("some text");
    for (const sample of samples) expect(sample.checkpoints).toBe(0);
    for (const sample of samples) expect(sample.rows).toBe(0);
    for (const frame of page.frames()) {
      const refreshed = page.waitForRequest(
        (request) =>
          request.frame() === frame &&
          request.url().endsWith("/agents/checkpoints"),
      );
      await frame.evaluate((run) => {
        const source = (
          window as unknown as {
            replayStream: { onmessage: (e: MessageEvent) => void };
          }
        ).replayStream;
        source.onmessage(
          new MessageEvent("message", {
            data: JSON.stringify({ ...run, status: "completed" }),
          }),
        );
      }, run);
      await refreshed;
    }
  });
}

test("a background refresh updating one session leaves the other sidebar rows idle", async ({ page }) => {
  test.setTimeout(150000);
  const stamp = 1764000000000;
  const sessions = Array.from({ length: 600 }, (_, i) => ({
    key: "history-" + i, sessionId: String(i), title: "History " + i,
    project: "C:/Example", updatedAt: stamp, bytes: 100,
  }));
  let changed = false;
  await page.route("**/__orvane/agents/sessions", (route) => route.fulfill({
    json: { sessions: changed ? [{ ...sessions[0], title: "Updated chat", updatedAt: stamp + 1 }, ...sessions.slice(1)] : sessions, runs: [] },
  }));
  await page.goto("/host-agents.html", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".cs-session-list time")).toHaveCount(sessions.length);
  await page.evaluate((stamp) => {
    const original = Date.prototype.toISOString;
    Object.assign(window, { oldRowsFormatted: 0 });
    Date.prototype.toISOString = function () {
      if (this.valueOf() === stamp) (window as Window & { oldRowsFormatted: number }).oldRowsFormatted++;
      return original.call(this);
    };
  }, stamp);
  changed = true;
  await expect(page.getByTitle("Updated chat", { exact: true })).toBeVisible({ timeout: 20000 });
  expect(await page.evaluate(() => (window as Window & { oldRowsFormatted: number }).oldRowsFormatted)).toBe(0);
});
