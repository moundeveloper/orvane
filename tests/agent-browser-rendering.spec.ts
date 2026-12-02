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

// The running step's title shimmer must not repaint every frame: a gradient
// animated on clipped text re-layerized the whole canvas 60 times a second
// (about 60% of the window's main thread while a turn ran). It now moves only
// by transform, so the compositor runs it, and the title is still read once.
test("the running step's title shimmers by transform only", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/tests/agent-sidebar-harness.html");
  await page.evaluate(async () => {
    const harness = await import("/tests/running-trail-harness.ts");
    harness.mountRunningTrail();
  });
  const trail = page.getByRole("region", { name: "Run steps" });
  const title = trail.locator(".trail-step.is-running h4");
  await expect(title).toHaveClass(/shimmer/);
  const text = (await title.innerText()).trim();
  expect(text.length).toBeGreaterThan(0);
  const result = await page.evaluate(() => {
    const step = document.querySelector(".trail-step.is-running")!;
    const h4 = step.querySelector("h4")!;
    const animated = document.getAnimations().filter((a) => {
      const target = (a.effect as KeyframeEffect | null)?.target;
      return target && step.contains(target as Node);
    });
    const properties = new Set<string>();
    for (const a of animated)
      for (const frame of (a.effect as KeyframeEffect).getKeyframes())
        for (const key of Object.keys(frame))
          if (!["offset", "computedOffset", "easing", "composite"].includes(key)) properties.add(key);
    const copies = [...h4.querySelectorAll(".shine, .shade")].map((span) => ({
      data: span.getAttribute("data-title"),
      hidden: span.getAttribute("aria-hidden"),
      content: getComputedStyle(span, "::before").content,
    }));
    return {
      animations: animated.length,
      properties: [...properties],
      color: getComputedStyle(h4).color,
      copies,
      selectable: h4.textContent!.trim(),
    };
  });
  // The helix and the shimmer animate, all by transform.
  expect(result.animations).toBeGreaterThan(2);
  expect(result.properties).toEqual(["transform"]);
  // The real title is there once (find, selection, screen readers); the two
  // drawn copies are CSS content.
  expect(result.selectable).toBe(text);
  await expect(trail.getByRole("heading", { name: text, exact: true })).toBeVisible();
  expect(result.color).toBe("rgba(0, 0, 0, 0)");
  expect(result.copies).toHaveLength(2);
  for (const copy of result.copies) {
    expect(copy.data).toBe(text);
    expect(copy.hidden).toBe("true");
    expect(copy.content).toBe(JSON.stringify(text));
  }
});
