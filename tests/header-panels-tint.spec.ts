import { test, expect, _electron as electron, type Page } from "@playwright/test";

// The header panels (Canvas guide, App groups, Layouts, Memory, Site memory)
// follow Auto tint on a dark wallpaper with a palette: frosted glass, dark
// fields (also while focused), and readable icons on the current layout row.
test("header panels follow Auto tint on a dark wallpaper", async ({}, info) => {
  test.setTimeout(240_000);
  const data = info.outputPath("data");
  const app = await electron.launch({ args: ["electron/main.mjs"], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ORVANE_PORT: "5248", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile"),
  } });
  try {
    const page: Page = await app.firstWindow({ timeout: 60_000 });
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    const panel = page.getByRole("region", { name: "Appearance settings" });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: /^Palette and background/ }).click();
    await panel.getByRole("radio", { name: "Image", exact: true }).click();
    const png = await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = c.height = 64;
      const ctx = c.getContext("2d")!; ctx.fillStyle = "#1d3a2c"; ctx.fillRect(0, 0, 64, 64);
      return c.toDataURL().split(",")[1]!;
    });
    await panel.locator('input[type="file"]').setInputFiles({ name: "dark.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await panel.getByRole("radio", { name: "Sage", exact: true }).click();
    await expect(page.locator(".workspace")).toHaveClass(/wallpaper-dark/);
    await panel.getByRole("button", { name: /^Apply/ }).click();
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Close workspace settings" }).click();

    // Average channel 0..1, composited over the dark glass (~0.2) by alpha.
    const lightness = (color: string) => {
      const m = color.match(/srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?|rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?/)!;
      const l = m[1] ? (+m[1] + +m[2] + +m[3]) / 3 : (+m[5] + +m[6] + +m[7]) / 765;
      const a = Number(m[4] ?? m[8] ?? 1);
      return l * a + 0.2 * (1 - a);
    };
    const look = (selector: string) => page.locator(selector).first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, color: cs.color, blur: cs.backdropFilter };
    });

    for (const [button, region] of [["Canvas guide", "Canvas guide"], ["App groups", "App groups editor"], ["Layouts", "Layouts"], ["Memory", "Memory"], ["Site memory", "Site memory"]]) {
      await page.locator(".top-actions").getByRole("button", { name: button, exact: true }).click();
      await expect(page.getByRole("region", { name: region })).toBeVisible();
      expect((await look(`section[aria-label="${region}"]`)).blur, region).toContain("blur");
      if (region === "App groups editor") {
        const name = page.getByRole("region", { name: region }).locator(".property > input").first();
        if (await name.count()) expect(lightness((await name.evaluate((el) => getComputedStyle(el).backgroundColor))), "group name field").toBeLessThan(0.5);
      }
      if (region === "Layouts") {
        const layouts = page.getByRole("region", { name: "Layouts" });
        await layouts.getByRole("textbox", { name: "New layout name" }).fill("Research");
        await layouts.getByRole("button", { name: /Save current/ }).click();
        const field = layouts.getByRole("textbox", { name: "New layout name" });
        await field.focus();
        expect(lightness((await look('section[aria-label="Layouts"] .layout-name')).bg), "focused layout name").toBeLessThan(0.5);
        const row = await look('section[aria-label="Layouts"] .layout-row.current');
        const icon = await look('section[aria-label="Layouts"] .layout-row.current .icon-button');
        expect(icon.color, "current row icons").toBe(row.color);
      }
      if (region === "Memory") {
        const add = page.locator(".memory-add").first();
        if (await add.count()) await add.click();
        const area = page.getByRole("region", { name: "Memory" }).locator("textarea").first();
        await area.focus();
        expect(lightness(await area.evaluate((el) => getComputedStyle(el).backgroundColor)), "focused memory field").toBeLessThan(0.5);
      }
      await page.keyboard.press("Escape");
      await page.mouse.click(1200, 600);
    }
  } finally {
    await app.close();
  }
});
