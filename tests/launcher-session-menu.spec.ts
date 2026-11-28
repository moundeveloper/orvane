import { test, expect, _electron as electron, type Page } from "@playwright/test";

// The launcher chat's ⋯ menu opens above the composer (nothing covers its
// items), and Shift doesn't draw a focus ring around the focused Appearance
// panel, on Plain and on a dark Auto tint wallpaper.
test("launcher ⋯ menu is not covered; Appearance panel has no Shift focus ring", async ({}, info) => {
  test.setTimeout(300_000);
  const data = info.outputPath("data");
  const app = await electron.launch({ args: ["electron/main.mjs"], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ORVANE_PORT: "5248", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile"),
  } });
  try {
    const page: Page = await app.firstWindow({ timeout: 60_000 });
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    const panel = page.getByRole("region", { name: "Appearance settings" });
    for (const wall of ["plain", "dark"]) {
      await page.getByRole("button", { name: "Workspace options" }).click();
      await page.getByRole("button", { name: /^Palette and background/ }).click();
      if (wall === "plain") await panel.getByRole("radio", { name: "Plain", exact: true }).click();
      else {
        await panel.getByRole("radio", { name: "Image", exact: true }).click();
        const png = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d")!; x.fillStyle = "#1f3530"; x.fillRect(0, 0, 64, 64); return c.toDataURL().split(",")[1]!; });
        await panel.locator('input[type="file"]').setInputFiles({ name: "d.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      }
      // Panel focus + Shift: no ring around the panel.
      await panel.evaluate((el) => (el as HTMLElement).focus());
      await page.keyboard.press("Shift");
      expect(await panel.evaluate((el) => getComputedStyle(el).outlineStyle), `${wall}: panel outline`).toBe("none");
      const apply = panel.getByRole("button", { name: /^Apply/ });
      if (await apply.isEnabled()) await apply.click();
      await page.getByRole("button", { name: "Workspace options" }).click();
      await page.getByRole("button", { name: "Close workspace settings" }).click();
      await page.locator(".dock").getByRole("button", { name: "AI launcher", exact: true }).click();
      const launcher = page.getByRole("dialog", { name: "AI launcher" });
      await launcher.getByRole("tab", { name: /^Sessions/ }).click();
      await launcher.locator(".session-row").first().click();
      await launcher.locator(".launcher-chat .cs-composer").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      await launcher.locator('.launcher-chat button[aria-label="More session actions"]').click();
      await page.waitForTimeout(300);
      const report = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#agent-launcher .cs-menu [role=menuitem]")].map((b) => {
        const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as HTMLElement;
        const chain: string[] = []; for (let n: HTMLElement | null = top; n && chain.length < 6; n = n.parentElement) { const cs = getComputedStyle(n); chain.push(`${n.tagName.toLowerCase()}.${[...n.classList].join(".")}[pos=${cs.position} z=${cs.zIndex}]`); }
        return `${b.innerText.trim().slice(0, 20)} -> ${b.contains(top) ? "visible" : "COVERED by " + chain.join(" < ")}`;
      }));
      expect(report.length).toBeGreaterThan(0);
      expect(report.filter((line) => !line.endsWith("visible")), wall).toEqual([]);
      await page.keyboard.press("Escape");
      await launcher.getByRole("tab", { name: "New task" }).click();
      await launcher.getByRole("button", { name: "Close AI launcher" }).click();
    }
  } finally { await app.close(); }
});
