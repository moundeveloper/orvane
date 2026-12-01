import { test, expect, _electron as electron, type Page } from "@playwright/test";
import { textProbe as probe } from "./launcher-probe";

// Every visible text in the AI launcher (New task, both dropdowns, Sessions with
// an open chat and expanded run details) stays readable over Auto tint glass,
// on dark and light wallpaper, with the default and Sage palettes. Provider
// letter badges and the "·" separator are decorative and skipped.
test("AI launcher text stays readable on Auto tint glass", async ({}, info) => {
  test.setTimeout(400_000);
  const data = info.outputPath("data");
  const app = await electron.launch({ args: ["electron/main.mjs"], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ORVANE_PORT: "5248", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile"),
  } });
  const report: string[] = [];
  try {
    const page: Page = await app.firstWindow({ timeout: 60_000 });
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    // Two Claude accounts, so chats show their account label and account menu.
    const account = (id: string, name: string, color: string, isDefault: boolean) => ({
      id, name, color, folder: "C:/fixture/" + id, isDefault, inherited: isDefault, generated: false, removed: false,
      newChats: true, running: 0, signingIn: false, sessions: 0, mcp: false,
      auth: { loggedIn: true, supported: true, checkedAt: Date.now() }, usage: null,
    });
    await page.route("**/__orvane/agents/claude-profiles", (route) => route.fulfill({ json: {
      profiles: [account("default", "Default", "#6f8998", true), account("work", "Work", "#4f7d5f", false)],
      newChatProfileId: "default", draft: { id: "", folder: "" },
    } }));
    await page.reload();
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
    const panel = page.getByRole("region", { name: "Appearance settings" });
    for (const [wall, base, dark] of [["dark", "#1d3a2c", true], ["light", "#dfeee0", false]] as const) {
      for (const palette of ["Orvane", "Sage"]) {
        await page.getByRole("button", { name: "Workspace options" }).click();
        await page.getByRole("button", { name: /^Palette and background/ }).click();
        await panel.getByRole("radio", { name: "Image", exact: true }).click();
        const png = await page.evaluate((base) => {
          const c = document.createElement("canvas"); c.width = c.height = 64;
          const ctx = c.getContext("2d")!; ctx.fillStyle = base; ctx.fillRect(0, 0, 64, 64);
          return c.toDataURL().split(",")[1]!;
        }, base);
        await panel.locator('input[type="file"]').setInputFiles({ name: `${wall}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
        await panel.getByRole("radio", { name: palette, exact: true }).click();
        await expect(page.locator(".workspace")).toHaveClass(dark ? /wallpaper-dark/ : /^(?!.*wallpaper-dark).*workspace-wallpaper/);
        await panel.getByRole("button", { name: /^Apply/ }).click();
        await page.getByRole("button", { name: "Workspace options" }).click();
        await page.getByRole("button", { name: "Close workspace settings" }).click();
        await page.locator(".dock").getByRole("button", { name: "AI launcher", exact: true }).click();
        const launcher = page.getByRole("dialog", { name: "AI launcher" });
        await expect(launcher.locator(".cs-composer.agent-composer")).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(500);
        const run = async (label: string, root = "#agent-launcher") => {
          const lines = (await page.evaluate(probe, { root, backdrop: base }))
            .filter((line) => !/session-provider|cs-sep/.test(line));
          report.push(...lines.map((line) => `${wall} ${palette} ${label}: ${line}`));
        };
        await run("new task");
        // The project folder browser (Alt+O) follows the same glass.
        await launcher.getByRole("textbox", { name: "Message", exact: true }).press("Alt+o");
        await expect(launcher.locator(".folder-browser .fb-row").first()).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(300);
        await page.screenshot({ path: info.outputPath(`folder-browser-${wall}-${palette}.png`) });
        await run("folder browser", "#agent-launcher .folder-browser");
        await page.keyboard.press("Escape");
        await launcher.locator(".launcher-provider").click();
        await page.waitForTimeout(500);
        await run("provider dropdown", ".agent-launcher-popovers .select-popover");
        await page.keyboard.press("Escape");
        await launcher.locator(".cs-model").first().click();
        await page.waitForTimeout(500);
        await run("model dropdown", "body > .select-popover, .select-popover.select-fixed-search");
        await page.keyboard.press("Escape");
        await launcher.getByRole("tab", { name: /^Sessions/ }).click();
        // Transcripts come from this machine's CLIs (read only); with none, only the list is checked.
        if (await launcher.locator(".session-row").count()) {
          await launcher.locator(".session-row").first().click();
          await expect(launcher.locator(".launcher-chat")).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(2500);
          await launcher.locator(".launcher-chat details:not([open]) > summary").evaluateAll((all) => all.forEach((s) => (s as HTMLElement).click()));
          await page.waitForTimeout(300);
          await launcher.locator(".launcher-chat button.row").evaluateAll((all) => all.slice(0, 3).forEach((s) => (s as HTMLElement).click()));
          await page.waitForTimeout(500);
          // The account menu of a Claude chat, and Send's circle under the pointer.
          const chip = launcher.locator(".launcher-chat .ac-chip");
          if (await chip.count()) {
            await chip.click();
            await page.waitForTimeout(400);
            await run("account menu", "body > .ac-menu");
            await page.screenshot({ path: info.outputPath(`${wall}-${palette}-account-menu.png`) });
            await page.keyboard.press("Escape");
          } else report.push(`${wall} ${palette}: no account chip on the first chat`);
          const send = launcher.locator(".launcher-chat .cs-send");
          await send.hover();
          await page.screenshot({ path: info.outputPath(`${wall}-${palette}-send-hover.png`) });
          const sendLook = await send.evaluate((n) => `${getComputedStyle(n).backgroundColor} ${getComputedStyle(n).color} ${getComputedStyle(n).opacity}`);
          const [r, g, b] = sendLook.match(/\d+(\.\d+)?/g)!.map(Number);
          if (dark && !sendLook.startsWith("rgba(0, 0, 0, 0)") && (r + g + b) / 3 > 150)
            report.push(`${wall} ${palette}: Send turns light under the pointer (${sendLook})`);
          await page.mouse.move(5, 5);
          for (const at of [0, 0.25, 0.5, 0.75, 1]) {
            await launcher.locator(".launcher-chat .cs-chat").evaluate((n, at) => { n.scrollTop = (n.scrollHeight - n.clientHeight) * at; }, at);
            await page.waitForTimeout(300);
            await run(`sessions @${at}`);
          }
        } else await run("sessions");
        await launcher.getByRole("tab", { name: "New task" }).click();
        await launcher.getByRole("button", { name: "Close AI launcher" }).click();
      }
    }
  } finally {
    await app.close();
  }
  expect(report).toEqual([]);
});
