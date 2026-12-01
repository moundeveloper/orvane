import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// Scripts view paging (UI Maker Lab r2 "Paged table"): 50 scripts per page,
// search/chips/sort run over the whole account, keyboard paging.
// The first mount compiles the harness on a cold Vite server.
test.describe.configure({ timeout: 90_000 });
async function mount(page: Page, count = 412) {
  await page.goto("/");
  await page.evaluate(async (count) => {
    const module = "/tests/scripts-windowing-harness.ts";
    (window as any).scriptsFixture = (await import(module)).mountScriptsFixture(
      "scripts",
      count,
    );
  }, count);
  const root = page.locator("#scripts-fixture");
  await expect(root.locator(".script-row").first()).toBeVisible();
  return root;
}
const calls = (page: Page) =>
  page.evaluate(() =>
    (window as any).scriptsFixture.calls.filter((c: any) => c.op === "scripts"),
  );

test("the table shows one page of 50 and the pager moves between pages", async ({ page }) => {
  const root = await mount(page);
  const pager = root.locator(".sc-pager");
  await expect(root.locator(".script-row")).toHaveCount(50);
  await expect(pager).toContainText("1–50");
  await expect(pager).toContainText("of 412 scripts");
  await expect(pager.locator(".sc-pg[aria-current='page']")).toHaveText("1");
  await expect(pager.getByRole("button", { name: "Page 9" })).toBeVisible();

  await pager.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(pager).toContainText("51–100");
  await expect(root.locator(".script-row .sc-name").first()).toHaveText("Script 00050");
  expect((await calls(page)).at(-1).args.page).toBe(1);

  await pager.getByRole("button", { name: "Page 9" }).click();
  await expect(pager).toContainText("401–412");
  await expect(root.locator(".script-row")).toHaveCount(12);
  await expect(pager.getByRole("button", { name: "Next page" })).toBeDisabled();
});

test("search runs over the whole account and reports the matches", async ({ page }) => {
  const root = await mount(page);
  // Script 00400 sits on page 9, never loaded.
  await root.getByRole("textbox", { name: "Search all scripts" }).fill("Script 0040");
  await expect(root.locator(".sc-pager")).toContainText(
    "of 10 matching · searched all 412 scripts",
  );
  await expect(root.locator(".script-row .sc-name").first()).toHaveText("Script 00400");
  const last = (await calls(page)).at(-1);
  expect(last.args).toMatchObject({ page: 0, search: "Script 0040" });
});

test("typing a search sends one query after the pause, not one per key", async ({ page }) => {
  const root = await mount(page);
  const before = (await calls(page)).length;
  await root.getByRole("textbox", { name: "Search all scripts" }).pressSequentially("Script 0040", { delay: 80 });
  await expect(root.locator(".sc-pager")).toContainText("of 10 matching");
  const searches = (await calls(page)).slice(before);
  expect(searches.map((c: any) => c.args.search)).toEqual(["Script 0040"]);
});

test("PgDn and arrow keys past the last row move to the next page", async ({ page }) => {
  const root = await mount(page);
  const rows = root.locator(".script-row");
  await rows.first().click();
  await page.keyboard.press("PageDown");
  await expect(root.locator(".sc-pager")).toContainText("51–100");
  await expect(rows.first()).toBeFocused();
  await expect(rows.first()).toContainText("Script 00050");
  await page.keyboard.press("ArrowUp");
  await expect(root.locator(".sc-pager")).toContainText("1–50");
  await expect(root.locator(".script-row[aria-selected='true']")).toContainText("Script 00049");
  await page.keyboard.press("ArrowDown");
  await expect(root.locator(".sc-pager")).toContainText("51–100");
  await expect(root.locator(".script-row[aria-selected='true']")).toContainText("Script 00050");
});

test("while a page loads the rows stay dimmed and the pager says which page", async ({ page }) => {
  const root = await mount(page);
  await page.evaluate(() => (window as any).scriptsFixture.holdScripts());
  await root.locator(".sc-pager").getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(root.locator(".sc-pager")).toContainText("Loading page 2 of 9");
  await expect(root.locator(".sc-rows")).toHaveClass(/sc-loading/);
  await expect(root.locator(".script-row .sc-name").first()).toHaveText("Script 00000");
  await page.evaluate(() => (window as any).scriptsFixture.releaseScripts());
  await expect(root.locator(".sc-pager")).toContainText("51–100");
  await expect(root.locator(".sc-rows")).not.toHaveClass(/sc-loading/);
});
