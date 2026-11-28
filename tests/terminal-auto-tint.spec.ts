import { readFile } from "node:fs/promises";
import { test, expect, _electron as electron, type Page, type TestInfo } from "./fixtures";

async function verifyTint(page: Page, info: TestInfo) {
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
  await page.evaluate(() => {
    const read = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args: Parameters<typeof read>) {
      if (this.canvas.width === 16 && this.canvas.height === 16)
        document.documentElement.dataset.tintSamples = String(Number(document.documentElement.dataset.tintSamples || 0) + 1);
      return read.apply(this, args);
    };
  });
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: "Create Terminal", exact: true }).click();
  const terminal = page.locator(".app-frosted");
  const dock = page.getByRole("navigation", { name: "Canvas apps" });
  const dockTab = dock.locator(".dock-tab.active");
  const dockSearch = dock.getByRole("button", { name: "Search and commands" });
  const boardTools = page.getByRole("toolbar", { name: "Board tools" });
  const arrowTool = boardTools.getByRole("button", { name: "Arrow between apps" });
  const noteTool = boardTools.getByRole("button", { name: "Sticky note" });
  const header = page.locator(".top-actions");
  const groups = header.getByRole("button", { name: "App groups" });
  const options = header.getByRole("button", { name: "Workspace options" });
  const headerTint = () => header.evaluate((node) => getComputedStyle(node, "::before").backgroundColor);
  // In a visible Electron window the real cursor overrides synthetic hover,
  // so hover checks force :hover through DevTools instead.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  async function forceHover(control: typeof groups, on: boolean) {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const marker = `tint-${Date.now()}`;
    await control.evaluate((node, marker) => node.setAttribute("data-tint-probe", marker), marker);
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-tint-probe="${marker}"]` });
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: on ? ["hover"] : [] });
    await control.evaluate((node) => node.removeAttribute("data-tint-probe"));
    return nodeId;
  }
  async function paintedCorners(control: typeof groups) {
    const box = (await control.boundingBox())!;
    const png = (await page.screenshot({ clip: box, scale: "css" })).toString("base64");
    return page.evaluate(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      return [6, image.width - 7].map((x) => {
        const [r, g, b] = ctx.getImageData(x, 4, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      });
    }, png);
  }
  async function expectHover(control: typeof groups, background: string, foreground: string) {
    await forceHover(control, true);
    try {
      await expect(control).toHaveCSS("transition-duration", "0s");
      await expect(control).toHaveCSS("background-color", background);
      await expect(control).toHaveCSS("color", foreground);
      await expect(control.locator("svg")).toHaveCSS("stroke", foreground);
      // The painted fill is opaque: exactly the token color, whatever is behind.
      expect(await paintedCorners(control)).toEqual([background, background]);
    } finally {
      await forceHover(control, false);
    }
  }
  const rows = terminal.locator(".xterm-rows");
  await expect(rows).not.toHaveText(/^\s*$/, { timeout: 30_000 });
  const id = await terminal.locator(".terminal-pane").getAttribute("data-terminal-pane");
  // Existing output and the xterm instance must survive material changes.
  await terminal.locator(".xterm").evaluate((node) => node.setAttribute("data-tint-instance", "original"));
  await terminal.locator(".xterm").click();
  await page.keyboard.type('node -e "console.log(\'TINT\'+\'KEEP\')"');
  await page.keyboard.press("Enter");
  await expect(rows).toContainText("TINTKEEP");
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: /^Palette and background/ }).click();
  const panel = page.getByRole("region", { name: "Appearance settings" });
  await panel.getByRole("radio", { name: "Image", exact: true }).click();
  async function image(color: string) {
    const png = await page.evaluate((color) => {
      const c = document.createElement("canvas"); c.width = c.height = 32;
      const ctx = c.getContext("2d")!; ctx.fillStyle = color; ctx.fillRect(0, 0, 32, 32);
      return c.toDataURL().split(",")[1]!;
    }, color);
    await panel.locator('input[type="file"]').setInputFiles({ name: "tint.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  }
  await image("#101820");
  await expect(terminal).toHaveCSS("background-color", "rgba(24, 36, 44, 0.46)");
  await expect(terminal).toHaveCSS("backdrop-filter", "blur(18px) saturate(1.3)");
  await expect(dock).toHaveCSS("background-color", "rgba(24, 36, 44, 0.72)");
  await expect(dock).toHaveCSS("backdrop-filter", "blur(18px) saturate(1.3)");
  await expect(dockTab).toHaveCSS("color", "rgb(39, 63, 80)");
  await expect(dock.getByRole("button", { name: "Create app" })).toHaveCSS("color", "rgb(223, 232, 237)");
  await expect(boardTools).toHaveCSS("background-color", "rgba(24, 36, 44, 0.72)");
  await expect(arrowTool).toHaveCSS("color", "rgb(223, 232, 237)");
  await expect.poll(headerTint).toBe("rgba(24, 36, 44, 0.72)");
  await expect(header.getByRole("button", { name: "App groups" })).toHaveCSS("color", "rgb(223, 232, 237)");
  await expect(terminal.locator(".app-title")).toHaveCSS("color", "rgb(223, 232, 237)");
  await expect(terminal.locator(".xterm-screen")).toHaveCSS("filter", "none");
  await expect(rows).toHaveCSS("color", "rgb(223, 232, 237)");
  await panel.getByRole("button", { name: /^Apply/ }).click();
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: "Close workspace settings" }).click();
  // The active dock tab keeps its selected look under the pointer.
  await expectHover(dockTab, "rgb(169, 187, 198)", "rgb(39, 63, 80)");
  for (const control of [groups, dockSearch, options, noteTool, arrowTool])
    await expectHover(control, "rgb(74, 98, 113)", "rgb(247, 250, 252)");
  await arrowTool.click();
  await expect(arrowTool).toHaveAttribute("aria-pressed", "true");
  // A just-picked tool still reads as selected while the pointer is on it.
  await expectHover(arrowTool, "rgb(169, 187, 198)", "rgb(39, 63, 80)");
  await dockSearch.hover();
  for (const selected of [arrowTool, dockTab]) {
    await expect(selected).toHaveCSS("background-color", "rgb(169, 187, 198)");
    await expect(selected).toHaveCSS("color", "rgb(39, 63, 80)");
  }
  await page.screenshot({ path: info.outputPath("board-tool-selected.png") });
  await page.keyboard.press("Escape");
  await expect(arrowTool).toHaveAttribute("aria-pressed", "false");
  await groups.click();
  await dockSearch.hover();
  await expect(groups).toHaveAttribute("aria-expanded", "true");
  await expect(groups).toHaveCSS("background-color", "rgb(169, 187, 198)");
  await expect(groups).toHaveCSS("color", "rgb(39, 63, 80)");
  await groups.click();
  await expectHover(groups, "rgb(74, 98, 113)", "rgb(247, 250, 252)");
  await page.screenshot({ path: info.outputPath("header-hover.png") });
  await dockTab.hover();
  await page.screenshot({ path: info.outputPath("terminal-dark.png") });
  await page.getByRole("button", { name: "Workspace options" }).click();
  // "Your workspace" shares the dock's glass, hover and light text.
  const workspacePanel = page.getByRole("region", { name: "Workspace settings" });
  await expect(workspacePanel).toHaveCSS("background-color", "rgba(24, 36, 44, 0.72)");
  await expect(workspacePanel.getByRole("heading", { name: "Your workspace" })).toHaveCSS("color", "rgb(223, 232, 237)");
  await expectHover(workspacePanel.getByRole("button", { name: "Export backup" }), "rgb(74, 98, 113)", "rgb(247, 250, 252)");
  await page.keyboard.press("Escape");
  // The AI launcher is one glass: frame, folder row and composer share it,
  // with faint light fields, light text and a readable placeholder.
  await dock.getByRole("button", { name: "AI launcher", exact: true }).click();
  const launcher = page.getByRole("dialog", { name: "AI launcher" });
  await expect(launcher).toHaveCSS("background-color", "rgba(24, 36, 44, 0.72)");
  const newTab = launcher.getByRole("tab", { name: "New task" });
  await expect(newTab).toHaveCSS("background-color", "rgb(169, 187, 198)");
  await expect(launcher.getByRole("tab", { name: /^Sessions/ })).toHaveCSS("color", "rgb(223, 232, 237)");
  const composer = launcher.locator(".cs-composer.agent-composer");
  await expect(composer).toHaveCSS("background-color", "rgba(255, 255, 255, 0.08)", { timeout: 20_000 });
  await expect(launcher.locator(".cs-folder.cs-card")).toHaveCSS("background-color", "rgba(255, 255, 255, 0.08)");
  const message = composer.locator("textarea");
  await message.focus();
  await expect(message).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await message.evaluate((node) => getComputedStyle(node, "::placeholder").color)).not.toBe("rgb(91, 108, 119)");
  // The text cursor shows on dark glass, and Send stays readable once enabled.
  await expect(message).toHaveCSS("caret-color", "rgb(223, 232, 237)");
  await message.fill("Check the deploy log");
  const send = composer.locator(".cs-send");
  await expect(send).toBeEnabled();
  await expect(send).toHaveCSS("background-color", "rgb(169, 187, 198)");
  await expect(send).toHaveCSS("color", "rgb(39, 63, 80)");
  await page.screenshot({ path: info.outputPath("launcher-dark-typing.png") });
  await message.fill("");
  // The provider dropdown opens as dark glass with light options.
  await launcher.locator(".launcher-provider").click();
  const providers = page.locator(".agent-launcher-popovers .select-popover");
  await expect(providers).toHaveCSS("background-color", "rgba(24, 36, 44, 0.94)");
  await expect(providers.getByRole("option", { name: "Claude Code" })).toHaveCSS("color", "rgb(223, 232, 237)");
  await page.keyboard.press("Escape");
  await expect(providers).toBeHidden();
  await launcher.getByRole("button", { name: "Close AI launcher" }).click();
  await expect(launcher).toBeHidden();
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: /^Palette and background/ }).click();
  // With a palette, the bars and their hover/selected fills follow it; the
  // three bars stay identical to each other, and Orvane keeps its defaults.
  async function checkPalette(defaultText: string, defaultFill: string, defaultSelected: string) {
    const hovered = async (control: typeof groups) => {
      await forceHover(control, true);
      try {
        return await control.evaluate((node) => { const s = getComputedStyle(node); return `${s.backgroundColor} | ${s.color}`; });
      } finally {
        await forceHover(control, false);
      }
    };
    const bars = async () => [
      await dock.evaluate((node) => getComputedStyle(node).backgroundColor),
      await boardTools.evaluate((node) => getComputedStyle(node).backgroundColor),
      await headerTint(),
      // The open Appearance panel shares the same glass.
      await panel.evaluate((node) => getComputedStyle(node).backgroundColor),
    ];
    // Reopening Appearance re-samples the wallpaper; start from the settled tint.
    const dark = defaultFill === "rgb(74, 98, 113)";
    const settled = () => expect(page.locator(".workspace")).toHaveClass(dark ? /wallpaper-dark/ : /^(?!.*wallpaper-dark)/);
    await settled();
    const orvaneBars = await bars();
    const looks: string[] = [];
    for (const name of ["Sage", "Heather"]) {
      await panel.getByRole("radio", { name }).click();
      // A palette change re-samples the wallpaper; wait for the settled tint.
      await settled();
      await expect.poll(() => hovered(dockSearch)).toBe(await hovered(groups));
      const look = await hovered(groups);
      expect(look).not.toBe(`${defaultFill} | ${defaultText}`);
      expect(look.split(" | ")[0]).not.toBe(defaultFill);
      expect(await hovered(dockSearch)).toBe(look);
      expect(await hovered(noteTool)).toBe(look);
      const [dockBar, railBar, headerBar, panelBar] = await bars();
      expect(dockBar).not.toBe(orvaneBars[0]);
      expect(railBar).toBe(dockBar);
      expect(headerBar).toBe(dockBar);
      expect(panelBar).toBe(dockBar);
      // Appearance's own palette chips use the same hover fill.
      expect((await hovered(panel.getByRole("radio", { name: "Harbor" }))).split(" | ")[0]).toBe(look.split(" | ")[0]);
      // The active tab keeps a palette selected fill, distinct from hover.
      const selected = await dockTab.evaluate((node) => getComputedStyle(node).backgroundColor);
      expect(selected).not.toBe(defaultSelected);
      expect(selected).not.toBe(look.split(" | ")[0]);
      looks.push(look + dockBar);
    }
    expect(looks[0]).not.toBe(looks[1]);
    // On a dark wallpaper the palette must not turn Create app into a light pill.
    if (defaultFill === "rgb(74, 98, 113)")
      await expect(dock.getByRole("button", { name: "Create app" })).toHaveCSS("background-color", "rgba(255, 255, 255, 0.12)");
    await panel.getByRole("radio", { name: "Orvane", exact: true }).click();
    await settled();
    await expect.poll(bars).toEqual(orvaneBars);
    await expect.poll(() => hovered(groups)).toBe(`${defaultFill} | ${defaultText}`);
  }
  await checkPalette("rgb(247, 250, 252)", "rgb(74, 98, 113)", "rgb(169, 187, 198)");
  // Soften alone can turn a dark source into a light background.
  const samples = await page.locator("html").getAttribute("data-tint-samples");
  await panel.getByRole("slider", { name: "Soften background" }).press("End");
  await expect(terminal).toHaveCSS("background-color", "rgba(247, 250, 252, 0.42)");
  await expect(dock).toHaveCSS("background-color", "rgba(247, 250, 252, 0.76)");
  await expect(boardTools).toHaveCSS("background-color", "rgba(247, 250, 252, 0.76)");
  await expect.poll(headerTint).toBe("rgba(247, 250, 252, 0.76)");
  await expect(rows).toHaveCSS("color", "rgb(43, 58, 68)");
  await checkPalette("rgb(39, 63, 80)", "rgb(216, 230, 238)", "rgb(196, 216, 228)");
  await panel.getByRole("slider", { name: "Soften background" }).press("Home");
  await expect(rows).toHaveCSS("color", "rgb(223, 232, 237)");
  await expect(dock).toHaveCSS("background-color", "rgba(24, 36, 44, 0.72)");
  await expect(page.locator("html")).toHaveAttribute("data-tint-samples", samples!);
  await image("#f5f7fa");
  await expect(terminal).toHaveCSS("background-color", "rgba(247, 250, 252, 0.42)");
  await expect(rows).toHaveCSS("color", "rgb(43, 58, 68)");
  await panel.getByRole("button", { name: /^Apply/ }).click();
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: "Close workspace settings" }).click();
  for (const control of [groups, dockSearch, options, noteTool, arrowTool])
    await expectHover(control, "rgb(216, 230, 238)", "rgb(39, 63, 80)");
  await arrowTool.click();
  await expectHover(arrowTool, "rgb(196, 216, 228)", "rgb(39, 63, 80)");
  await page.keyboard.press("Escape");
  await expect(arrowTool).toHaveAttribute("aria-pressed", "false");
  await page.screenshot({ path: info.outputPath("terminal-light.png") });
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: /^Palette and background/ }).click();
  await panel.getByRole("radio", { name: "Video", exact: true }).click();
  // Imported videos have no bundled poster. Sample their first decoded frame.
  const beforeVideo = Number(await page.locator("html").getAttribute("data-tint-samples"));
  await panel.locator('input[type="file"]').setInputFiles({ name: "rain.webm", mimeType: "video/webm", buffer: await readFile("public/themes/rain.webm") });
  await expect(page.locator(".theme-wallpaper video")).toHaveAttribute("src", /^blob:/);
  await expect.poll(async () => Number(await page.locator("html").getAttribute("data-tint-samples"))).toBeGreaterThan(beforeVideo);
  await expect(terminal).toHaveCSS("background-color", "rgba(247, 250, 252, 0.42)");
  await expect(dock).toHaveCSS("background-color", "rgba(247, 250, 252, 0.76)");
  await expect(rows).toHaveCSS("color", "rgb(43, 58, 68)");
  await panel.getByRole("radio", { name: "Plain", exact: true }).click();
  await expect(terminal).toHaveCSS("background-color", "rgba(247, 250, 252, 0.08)");
  await expect(terminal).toHaveCSS("backdrop-filter", "blur(8px) saturate(1.2)");
  await expect(dock).toHaveCSS("background-color", "rgb(245, 248, 250)");
  await expect(dock).toHaveCSS("backdrop-filter", "none");
  await expect(boardTools).toHaveCSS("background-color", "rgba(247, 249, 250, 0.92)");
  await expect.poll(headerTint).toMatch(/^rgba\(247, 250, 252, 0\.(?:898|9)\)$/);
  await panel.getByRole("button", { name: /^Discard/ }).click();
  await expect(terminal).toHaveCSS("background-color", "rgba(247, 250, 252, 0.42)");
  expect(await terminal.locator(".terminal-pane").getAttribute("data-terminal-pane")).toBe(id);
  await expect(rows).toContainText("TINTKEEP");
  await expect(terminal.locator(".xterm")).toHaveAttribute("data-tint-instance", "original");
}

test("Terminal Auto tint switches the live shell between dark, light and Plain", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem("orvane.examples.v1", "installed"));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await verifyTint(page, info);
});

test("desktop Terminal Auto tint matches the approved wallpaper materials", async ({}, info) => {
  test.setTimeout(180_000);
  const data = info.outputPath("data");
  const app = await electron.launch({ args: ["electron/main.mjs"], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ORVANE_PORT: "5248", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile"),
  } });
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    await verifyTint(page, info);
  } finally { await app.close(); }
});
