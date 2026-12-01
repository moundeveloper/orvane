// Do fast requests wait behind slow ones in the owner's real workspace?
// Chromium opens at most 6 HTTP/1.1 connections per origin, and each open
// event stream (File Explorer watch, UI Maker, Comp) holds one for good.
//   DATA=<dir from live-profile> node --import tsx bench/live-queue.ts
import { _electron as electron } from "@playwright/test";
import { join } from "node:path";
const data = process.env.DATA!;
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const app = await electron.launch({ args: ["electron/main.mjs"], env: { ...env, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_PORT: "5198", ORVANE_USER_DATA: join(data, "profile") } });
try {
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const open = new Map<string, string>();
  cdp.on("Network.responseReceived", (e: any) => { if (e.response.mimeType === "text/event-stream") open.set(e.requestId, new URL(e.response.url).pathname); });
  const sockets: string[] = [];
  cdp.on("Network.webSocketCreated", (e: any) => sockets.push(new URL(e.url).pathname));
  cdp.on("Network.loadingFinished", (e: any) => open.delete(e.requestId));
  cdp.on("Network.loadingFailed", (e: any) => open.delete(e.requestId));
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  await page.reload(); // so every stream opens with network tracking on
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(15000);
  await page.evaluate("window.__name = (f) => f");
  console.log("open event streams:", [...open.values()], "websockets:", sockets);
  const result = await page.evaluate(async () => {
    const post = (url: string, body: unknown) => { const t = performance.now(); return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.text()).then(() => Math.round(performance.now() - t)); };
    const fast = () => post("/__orvane/agents/default-modes", {});
    const alone = await Promise.all(Array.from({ length: 6 }, fast));
    const spaces: { id: string }[] = await (await fetch("/__orvane/git/git_workspace_list", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
    const slow = Array.from({ length: 4 }, () => post("/__orvane/git/git_history", { workspaceId: spaces[0].id, limit: 150 }));
    await new Promise((r) => setTimeout(r, 20));
    const behind = await Promise.all(Array.from({ length: 6 }, fast));
    return { alone, slow: await Promise.all(slow), behind };
  });
  console.log(JSON.stringify(result));
} finally { await app.close(); }
