import { test, expect } from "./fixtures";
import { readFile } from "node:fs/promises";

test("streaming a long agent run formats only visible steps and expands in order", async ({
  page,
}) => {
  await page.goto("/tests/agent-sidebar-harness.html");
  const hiddenReads = await page.evaluate(async () => {
    const harness = await import("/tests/streaming-trail-harness.ts");
    return harness.mountTrail();
  });
  const trail = page.getByRole("region", { name: "Run steps" });
  await expect(trail.locator("li")).toHaveCount(6);
  await expect(trail.locator("li").last()).toHaveText("Reply 49");
  expect(hiddenReads).toBe(0);
  await trail.getByRole("button", { name: "94 earlier steps" }).click();
  await expect(trail.locator("li")).toHaveCount(100);
  await expect(trail.locator("li").first()).toContainText("echo 0");
});

test("Browser login detection skips layout reads on unrelated fields", async ({
  page,
}) => {
  const preload = await readFile("electron/password-fill.cjs", "utf8");
  await page.route("**/form-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><main>" + "<input>".repeat(300) + "</main>",
    }),
  );
  await page.addInitScript({
    content: `
    window.fieldReads = 0;
    window.loginQueries = 0;
    const rects = HTMLInputElement.prototype.getClientRects;
    HTMLInputElement.prototype.getClientRects = function() {
      if (!this.autocomplete) window.fieldReads++;
      return rects.call(this);
    };
    const require = () => ({ipcRenderer: {on() {}, invoke() { window.loginQueries++; return Promise.resolve({}); }}});
    ${preload}
  `,
  });
  await page.goto("/form-fixture");
  expect(await page.evaluate(() => (window as any).fieldReads)).toBe(0);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.setAttribute("autocomplete", "section-login USERNAME");
    document.body.appendChild(input);
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).loginQueries))
    .toBe(1);
});
