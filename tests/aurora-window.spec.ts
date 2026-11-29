import { test, expect, _electron as electron } from "@playwright/test";
import { existsSync } from "node:fs";

// Aurora Editor opens from Ctrl+K in its own frameless window (never on the
// canvas), with Aurora's own title bar and window buttons in Aurora's palette.
// Needs the Aurora project on this machine; skipped elsewhere.
const AURORA_DIR = process.env.ORVANE_AURORA_DIR || "C:/Users/Moon/Documents/CodingProjects/Web/Vue/aurora-editor";
const AURORA_PORT = "5182";

test("Ctrl+K opens Aurora Editor in its own frameless window", async ({}, info) => {
  test.skip(!existsSync(`${AURORA_DIR}/node_modules/vite/bin/vite.js`), "Aurora Editor is not installed here");
  test.setTimeout(180000);
  const data = info.outputPath("data");
  const app = await electron.launch({
    args: ["electron/main.mjs"],
    env: {
      ...(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>),
      ORVANE_PORT: "5196",
      ORVANE_DATA_DIR: data,
      ORVANE_MCP_STATE_DIR: data,
      ORVANE_USER_DATA: info.outputPath("profile"),
      ORVANE_AURORA_PORT: AURORA_PORT,
    },
  });
  const auroraUp = () => fetch(`http://localhost:${AURORA_PORT}/@vite/client`).then((r) => r.ok, () => false);
  try {
    const page = await app.firstWindow();
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60000 });
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog", { name: "Search and commands" }).getByRole("combobox", { name: "Search" }).fill("Aurora");
    await page.getByText("Open Aurora Editor", { exact: true }).click();

    // A second window appears: frameless, Aurora's background, maximized.
    await expect.poll(() => app.windows().length, { timeout: 90000 }).toBe(2);
    const aurora = app.windows().find((w) => w !== page)!;
    await aurora.waitForLoadState();
    expect(aurora.url()).toBe(`http://localhost:${AURORA_PORT}/`);
    const shell = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith("Aurora"))!;
      const outer = w.getSize(), inner = w.getContentSize();
      return { maximized: w.isMaximized(), titleBar: outer[1]! - inner[1]! > 24, background: w.getBackgroundColor() };
    });
    expect(shell.titleBar).toBe(false);
    expect(shell.background.toLowerCase()).toBe("#090a0d");
    await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith("Aurora"))!.isMaximized())).toBe(true);

    // Aurora's page gets only its window bridge, not Orvane's.
    expect(await aurora.evaluate(() => ({
      aurora: typeof (window as any).auroraDesktop?.closeWindow,
      orvane: typeof (window as any).orvaneDesktop,
    }))).toEqual({ aurora: "function", orvane: "undefined" });

    // Project browser: the header is the drag area, buttons stay clickable,
    // colours are Aurora's.
    const header = aurora.locator("header.browser-header");
    await expect(header).toHaveClass(/window-drag-bar/);
    const close = aurora.getByRole("button", { name: "Close Aurora" });
    await expect(close).toBeVisible();
    const look = await aurora.evaluate(() => {
      const h = document.querySelector("header.browser-header")!;
      const b = document.querySelector('[aria-label="Close Aurora"]')!;
      return { header: getComputedStyle(h).backgroundColor, button: (getComputedStyle(b) as any).appRegion ?? (getComputedStyle(b) as any).webkitAppRegion };
    });
    expect(look.header).toBe("rgb(18, 20, 26)");
    expect(look.button).toBe("no-drag");
    await aurora.screenshot({ path: info.outputPath("aurora-project-browser.png") });

    // Maximize/restore and minimize act on the Aurora window only.
    await aurora.getByRole("button", { name: "Restore window" }).click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith("Aurora"))!.isMaximized())).toBe(false);
    await expect(aurora.getByRole("button", { name: "Maximize window" })).toBeVisible();
    await aurora.getByRole("button", { name: "Maximize window" }).click();
    await expect(aurora.getByRole("button", { name: "Restore window" })).toBeVisible();

    // The editor's own top bar carries the same controls.
    await aurora.getByRole("button", { name: "Open", exact: true }).first().click();
    const top = aurora.locator("header.app-topbar");
    await expect(top).toHaveClass(/window-drag-bar/, { timeout: 30000 });
    await expect(top.getByRole("button", { name: "Close Aurora" })).toBeVisible();
    await aurora.screenshot({ path: info.outputPath("aurora-editor.png") });
    // Each window button shows a hover in Aurora's colours (close turns red),
    // checked with :hover forced through CDP so the real cursor can't reset it.
    const cdp = await aurora.context().newCDPSession(aurora);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    for (const [name, hoverBg] of [["Minimize window", "rgb(32, 35, 43)"], ["Restore window", "rgb(32, 35, 43)"], ["Close Aurora", "rgb(200, 105, 112)"]]) {
      const button = top.getByRole("button", { name });
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `header.app-topbar [aria-label="${name}"]` });
      const bg = () => button.evaluate((b) => getComputedStyle(b).backgroundColor);
      expect(await bg()).toBe("rgba(0, 0, 0, 0)");
      await top.locator(".window-controls").screenshot({ path: info.outputPath(`rest-${name.split(" ")[0]}.png`) });
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
      expect(await bg()).toBe(hoverBg);
      await top.locator(".window-controls").screenshot({ path: info.outputPath(`hover-${name.split(" ")[0]}.png`) });
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    }
    await cdp.detach();

    await aurora.getByRole("button", { name: "Minimize window" }).first().click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith("Aurora"))!.isMinimized())).toBe(true);
    // Opening again brings the same window back instead of a second one.
    await page.evaluate(() => (window as any).orvaneDesktop.openAurora());
    expect(app.windows().length).toBe(2);
    expect(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith("Aurora"))!.isMinimized())).toBe(false);

    await aurora.locator("header.app-topbar").getByRole("button", { name: "Close Aurora" }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    expect(await auroraUp()).toBe(true);
  } finally {
    await app.close();
  }
  // Quitting Orvane stops the Aurora servers it started.
  await expect.poll(auroraUp, { timeout: 15000 }).toBe(false);
});
