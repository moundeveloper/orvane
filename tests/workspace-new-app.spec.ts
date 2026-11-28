import { expect, test } from "./fixtures";

test.setTimeout(90_000);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("orvane.examples.v1", "installed"));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Workspace options" }).click();
});

test("New app tiles keep their Create names and the search filters and creates", async ({ page }) => {
  const panel = page.getByRole("region", { name: "Workspace settings" });
  const tiles = panel.locator(".new-app-tile");
  await expect(tiles).toHaveCount(12);
  for (const name of ["Create Git viewer", "Create Browser", "Create Certificate manager", "Create Terminal"])
    await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
  // Tiles drop the word "Create"; the long name is shortened on its tile.
  await expect(panel.getByRole("button", { name: "Create Certificate manager", exact: true })).toHaveText("Certificates");

  // / focuses the search from anywhere in the panel.
  await panel.getByRole("button", { name: "Create Browser", exact: true }).focus();
  await page.keyboard.press("/");
  const search = panel.getByRole("textbox", { name: "Search apps" });
  await expect(search).toBeFocused();

  // Descriptions match too: "codex" finds Agent sessions.
  await search.fill("codex");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAccessibleName("Create Agent sessions");
  await expect(tiles.first()).toHaveClass(/active/);

  await search.fill("zzz");
  await expect(tiles).toHaveCount(0);
  await expect(panel.getByText("No app called “zzz”")).toBeVisible();

  // Esc clears the search first and keeps the panel open.
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(tiles).toHaveCount(12);
  await expect(panel).toBeVisible();

  // Enter creates the highlighted match and closes the panel, as a click does.
  const before = await page.locator(".canvas-app").count();
  await search.fill("term");
  await expect(tiles).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".canvas-app")).toHaveCount(before + 1);
  await expect(page.locator(".terminal-pane").first()).toBeVisible({ timeout: 20000 });
});

test("arrow keys move the highlight through the tile grid", async ({ page }) => {
  const panel = page.getByRole("region", { name: "Workspace settings" });
  const search = panel.getByRole("textbox", { name: "Search apps" });
  await search.focus();
  await page.keyboard.press("ArrowDown");
  const active = panel.locator(".new-app-tile.active");
  await expect(active).toHaveAccessibleName("Create Git viewer");
  await panel.getByRole("button", { name: "Create Git viewer", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveAccessibleName("Create UI Maker");
  await expect(panel.getByRole("button", { name: "Create UI Maker", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(active).toHaveAccessibleName("Create Browser");
});

test("Tools and Backup and recovery keep every action", async ({ page }) => {
  const panel = page.getByRole("region", { name: "Workspace settings" });
  for (const name of [
    "Action library",
    "Edit action wheel",
    "Custom tools",
    "Add example apps",
    "Export backup",
    "Import backup",
    "Canvas rewind",
    "Restore previous workspace",
    "Recover earlier browser workspace",
  ])
    await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
  const box = panel.locator(".ws-box");
  await expect(box.getByRole("button", { name: "Export backup", exact: true })).toBeVisible();
  await expect(box.getByRole("button", { name: "Recover earlier browser workspace", exact: true })).toBeVisible();
  // A row hover shows a fill and keeps the text readable.
  const row = panel.getByRole("button", { name: "Custom tools", exact: true });
  await row.hover();
  await expect(row).toHaveCSS("background-color", "rgb(231, 238, 242)");
  await expect(row).toHaveCSS("color", "rgb(39, 63, 80)");
});
