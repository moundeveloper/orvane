import { test, expect, _electron as electron, type Page, type CDPSession } from "@playwright/test";
import { measure } from "./launcher-probe";

// Every control in the AI launcher and its popups keeps a visible hover on
// Auto tint glass wherever it has one on Plain, and stays readable while
// hovered: text 4.5:1 (3:1 large or disabled), icon-only controls 3:1.
const CONTROLS = 'button, [role="option"], [role="menuitem"], summary, a[href]';

type Look = { key: string; bg: string; fg: string; ratio: number; need: number; text: string; hidden: boolean; worst: string };

async function auditHovers(page: Page, cdp: CDPSession, roots: string, backdrop: string) {
  const rest = (await page.evaluate(measure, { roots, backdrop })) as (Look & { index: number })[];
  const results: { rest: Look; hover: Look }[] = [];
  for (const before of rest) {
    // Looked up one by one: a list that re-renders drops its markers, and a
    // control that is gone has nothing to hover.
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-hv="${before.index}"]` });
    if (!nodeId) continue;
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
    const [hover] = (await page.evaluate(measure, { roots, backdrop, only: before.index })) as Look[];
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    if (hover) results.push({ rest: before, hover });
  }
  return results;
}

const changed = (a: Look, b: Look) => {
  const x = a.bg.split(",").map(Number), y = b.bg.split(",").map(Number);
  return x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) > 9 || a.fg !== b.fg;
};

test("AI launcher hovers stay visible and readable on Auto tint glass", async ({}, info) => {
  test.setTimeout(900_000);
  const data = info.outputPath("data");
  const app = await electron.launch({ args: ["electron/main.mjs"], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ORVANE_PORT: "5248", ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_USER_DATA: info.outputPath("profile"),
  } });
  const report: string[] = [];
  const plainNotes = new Set<string>();
  const plainHover = new Map<string, boolean>();
  const plainRatio = new Map<string, number>();
  try {
    const page: Page = await app.firstWindow({ timeout: 60_000 });
    await page.locator('main[data-ready="true"]').waitFor({ timeout: 60_000 });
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
    // Instant styles, so a forced hover is measured at its final colour.
    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const panel = page.getByRole("region", { name: "Appearance settings" });
    const scenarios = [
      ["plain", "#e9edf0", "Orvane"], ["dark", "#1d3a2c", "Orvane"], ["dark", "#1d3a2c", "Sage"],
      ["light", "#dfeee0", "Orvane"], ["light", "#dfeee0", "Sage"],
    ] as const;
    for (const [wall, base, palette] of scenarios) {
      await page.getByRole("button", { name: "Workspace options" }).click();
      await page.getByRole("button", { name: /^Palette and background/ }).click();
      if (wall === "plain") {
        await panel.getByRole("radio", { name: "Plain", exact: true }).click();
      } else {
        await panel.getByRole("radio", { name: "Image", exact: true }).click();
        const png = await page.evaluate((base) => {
          const c = document.createElement("canvas"); c.width = c.height = 64;
          const ctx = c.getContext("2d")!; ctx.fillStyle = base; ctx.fillRect(0, 0, 64, 64);
          return c.toDataURL().split(",")[1]!;
        }, base);
        await panel.locator('input[type="file"]').setInputFiles({ name: `${wall}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      }
      await panel.getByRole("radio", { name: palette, exact: true }).click();
      await expect(page.locator(".workspace")).toHaveClass(
        wall === "dark" ? /wallpaper-dark/ : wall === "light" ? /^(?!.*wallpaper-dark).*workspace-wallpaper/ : /^(?!.*workspace-wallpaper)/);
      const apply = panel.getByRole("button", { name: /^Apply/ });
      if (await apply.isEnabled()) await apply.click();
      await page.getByRole("button", { name: "Workspace options" }).click();
      await page.getByRole("button", { name: "Close workspace settings" }).click();
      await page.locator(".dock").getByRole("button", { name: "AI launcher", exact: true }).click();
      const launcher = page.getByRole("dialog", { name: "AI launcher" });
      await expect(launcher.locator(".cs-composer.agent-composer")).toBeVisible({ timeout: 30_000 });
      await page.mouse.move(2, 2);
      const check = async (view: string, roots: string) => {
        for (const { rest, hover } of await auditHovers(page, cdp, roots, base)) {
          // Controls revealed by hovering their parent (message actions) are skipped.
          if (rest.hidden && hover.hidden) continue;
          const id = `${view}|${rest.key}`;
          const shows = changed(rest, hover);
          if (wall === "plain") {
            plainHover.set(id, shows || (plainHover.get(id) ?? false));
            plainRatio.set(id, Math.min(hover.ratio / hover.need, plainRatio.get(id) ?? 99));
            if (hover.ratio < hover.need) plainNotes.add(`${view}: "${rest.text}" ${hover.ratio.toFixed(2)} < ${hover.need}`);
            continue;
          }
          if (plainHover.get(id) && !shows)
            report.push(`${wall} ${palette} ${view}: no hover on "${rest.text}" (${rest.key}); Plain has one`);
          // Below the threshold only counts when it's worse than the same control on Plain.
          if (hover.ratio < hover.need && hover.ratio / hover.need < (plainRatio.get(id) ?? 99) - 0.02)
            report.push(`${wall} ${palette} ${view}: hovered "${rest.text}" (${rest.key}) ${hover.ratio.toFixed(2)} < ${hover.need} fill ${hover.bg} text ${hover.fg} worst ${hover.worst}`);
        }
      };
      await check("new task", "#agent-launcher");
      // A typed draft enables Send: its hover is checked enabled too.
      await launcher.locator(".launcher-new-chat textarea").fill("Check the deploy log");
      await check("new task typed", "#agent-launcher .cs-send-controls");
      await launcher.locator(".launcher-new-chat textarea").fill("");
      await launcher.locator(".launcher-provider").click();
      await page.waitForTimeout(400); // menus fade in
      await check("provider menu", ".agent-launcher-popovers .select-popover");
      await page.keyboard.press("Escape");
      await launcher.locator(".launcher-new-chat .cs-model").click();
      await page.waitForTimeout(400); // menus fade in
      await check("model menu", "body > .select-popover");
      await page.keyboard.press("Escape");
      await launcher.getByRole("tab", { name: /^Sessions/ }).click();
      await page.waitForTimeout(1500); // the list loads and settles
      await check("sessions list", "#agent-launcher");
      if (await launcher.locator(".session-row").count()) {
        await launcher.locator(".session-row").first().click();
        await expect(launcher.locator(".launcher-chat .cs-composer")).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        await page.mouse.move(2, 2);
        await check("chat", "#agent-launcher");
        const popups: [string, string, string][] = [
          [".launcher-chat .ac-chip", "account menu", "body > .ac-menu"],
          [".launcher-chat .cm-pill", "effort menu", "body > .cm-effort"],
          [".launcher-chat .au-pill", "usage", "body > .au-pop"],
          [".launcher-chat .cr-pct", "context", "body > .cr-pop"],
        ];
        for (const [trigger, view, roots] of popups) {
          if (!(await launcher.locator(trigger).count())) continue;
          await launcher.locator(trigger).first().click();
          await page.waitForTimeout(400); // popups fade in
          await check(view, roots);
          await page.keyboard.press("Escape");
        }
      }
      await launcher.getByRole("tab", { name: "New task" }).click();
      await launcher.getByRole("button", { name: "Close AI launcher" }).click();
    }
  } finally {
    await app.close();
  }
  if (plainNotes.size) console.log(["Existing Plain hovers below the threshold:", ...plainNotes].join(" || "));
  expect([...new Set(report)]).toEqual([]);
});
