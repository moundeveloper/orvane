import { expect, test, type Page } from "./fixtures";
import type { CDPSession } from "@playwright/test";
import { measure } from "./launcher-probe";

// The New app tiles, Tools rows and Backup box in Your workspace keep a
// visible hover that stays readable on Plain, light and dark wallpapers, with
// the default palette and a custom one.
type Look = { key: string; bg: string; fg: string; ratio: number; need: number; text: string; hidden: boolean; worst: string };
const OURS = /new-app-tile|ws-row|ws-button/;

async function audit(page: Page, cdp: CDPSession, backdrop: string) {
  const roots = ".workspace-panel";
  const rest = ((await page.evaluate(measure, { roots, backdrop })) as (Look & { index: number })[]).filter((l) => OURS.test(l.key));
  const out: { rest: Look; hover: Look }[] = [];
  for (const before of rest) {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-hv="${before.index}"]` });
    if (!nodeId) continue;
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
    const [hover] = (await page.evaluate(measure, { roots, backdrop, only: before.index })) as Look[];
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    if (hover) out.push({ rest: before, hover });
  }
  return out;
}

const changed = (a: Look, b: Look) => {
  const x = a.bg.split(",").map(Number), y = b.bg.split(",").map(Number);
  return x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) > 9 || a.fg !== b.fg;
};

test("Your workspace hovers stay visible and readable on every background", async ({ page }, info) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => localStorage.setItem("orvane.examples.v1", "installed"));
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const appearance = page.getByRole("region", { name: "Appearance settings" });
  const report: string[] = [];
  const scenarios = [
    ["plain", "#e9edf0", "Orvane"], ["plain", "#e9edf0", "Sage"],
    ["dark", "#1d3a2c", "Orvane"], ["dark", "#1d3a2c", "Sage"],
    ["light", "#dfeee0", "Orvane"], ["light", "#dfeee0", "Sage"],
  ] as const;
  for (const [wall, base, palette] of scenarios) {
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: /^Palette and background/ }).click();
    if (wall === "plain") await appearance.getByRole("radio", { name: "Plain", exact: true }).click();
    else {
      await appearance.getByRole("radio", { name: "Image", exact: true }).click();
      const png = await page.evaluate((base) => {
        const c = document.createElement("canvas"); c.width = c.height = 64;
        const ctx = c.getContext("2d")!; ctx.fillStyle = base; ctx.fillRect(0, 0, 64, 64);
        return c.toDataURL().split(",")[1]!;
      }, base);
      await appearance.locator('input[type="file"]').setInputFiles({ name: `${wall}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    }
    await appearance.getByRole("radio", { name: palette, exact: true }).click();
    await expect(page.locator(".workspace")).toHaveClass(
      wall === "dark" ? /wallpaper-dark/ : wall === "light" ? /^(?!.*wallpaper-dark).*workspace-wallpaper/ : /^(?!.*workspace-wallpaper)/);
    const apply = appearance.getByRole("button", { name: /^Apply/ });
    if (await apply.isEnabled()) await apply.click();
    await appearance.getByRole("button", { name: "Back to Your workspace" }).click();
    const panel = page.getByRole("region", { name: "Workspace settings" });
    await expect(panel.locator(".new-app-tile")).toHaveCount(12);
    await page.mouse.move(2, 2);
    for (const { rest, hover } of await audit(page, cdp, base)) {
      if (!changed(rest, hover)) report.push(`${wall} ${palette}: no hover on "${rest.text}" (${rest.key})`);
      if (hover.ratio < hover.need)
        report.push(`${wall} ${palette}: hovered "${rest.text}" ${hover.ratio.toFixed(2)} < ${hover.need} (${hover.worst})`);
      if (rest.ratio < rest.need)
        report.push(`${wall} ${palette}: "${rest.text}" at rest ${rest.ratio.toFixed(2)} < ${rest.need} (${rest.worst})`);
    }
    await panel.getByRole("textbox", { name: "Search apps" }).fill("o");
    await panel.screenshot({ path: info.outputPath(`panel-${wall}-${palette}.png`) });
    await panel.getByRole("textbox", { name: "Search apps" }).fill("");
    await panel.getByRole("button", { name: "Restore previous workspace", exact: true }).hover();
    await panel.screenshot({ path: info.outputPath(`panel-${wall}-${palette}-hover.png`) });
    await page.getByRole("button", { name: "Close workspace settings" }).click();
  }
  expect(report, report.join("\n")).toEqual([]);
});
