import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const page = (text: string) =>
  `<!doctype html><html><head><style>body{margin:0;display:grid;place-items:center;height:240px;background:#e9edf0;font:14px Inter,sans-serif}#card{padding:24px 32px;background:#fff;border-radius:8px}</style></head><body><div id="card">${text}</div></body></html>`;

async function openUiMaker(p: Page) {
  await p.setViewportSize({ width: 1500, height: 900 });
  await p.goto("/");
  p.setDefaultTimeout(8000);
  await p.getByRole("button", { name: "Workspace options" }).click();
  await p.getByRole("button", { name: "Create UI Maker" }).click();
  // Bring the new app into view: the canvas hides apps it does not show.
  await p.getByRole("navigation", { name: "Canvas apps" }).getByRole("button", { name: "UI Maker" }).click();
  const app = p.locator(".canvas-app").last();
  await p.locator(".help").waitFor({ timeout: 30_000 });
  await p.locator(".help").dispatchEvent("pointerdown");
  await app.getByTitle("New component").click();
  await app.getByLabel("New component name").fill("Card");
  await app.getByLabel("New component name").press("Enter");
  // A new component opens straight away.
  await expect(app.locator(".crumb b")).toBeVisible({ timeout: 15_000 });
  const post = async (op: string, body: object) => {
    const r = await p.request.post(`/__orvane/uimaker/${op}`, { data: body });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  await expect.poll(async () => (await post("state", {})).state.components.length).toBe(1);
  return { app, post };
}

test("UI Maker versions sit beside the section tabs and compare is two-way with swap", async ({ page: p }) => {
  test.setTimeout(120_000);
  const { app, post } = await openUiMaker(p);
  // Two picked Lab variants make v2 and v3.
  for (const n of [2, 3]) {
    await post("lab-start", { c: "card", title: `Round ${n}`, kind: "redesign" });
    await post("lab-write", { c: "card", variant: "a", label: "A", html: page(`Version ${n}`) });
    await post("lab-pick", { c: "card", variant: "a" });
  }
  const trigger = app.locator(".editor-controls .vpick .vtrigger");
  await expect(trigger).toHaveText(/v3\s*Latest/, { timeout: 30_000 });
  // The picker follows the section tabs in the header.
  expect(await app.locator(".editor-controls").evaluate(el => el.querySelector(".pills")!.nextElementSibling!.classList.contains("vpick"))).toBe(true);
  await expect(app.locator(".timeline")).toHaveCount(0);

  // The header stays on one row: in this narrow app the steppers give way
  // to Alt+arrow keys. Stepping back marks the version as older.
  await expect(app.getByRole("button", { name: "Previous version" })).toBeHidden();
  await app.locator('[data-el="viewport"]').hover();
  await p.keyboard.press("Alt+ArrowLeft");
  await expect(trigger).toHaveText(/v2\s*of v3/);
  await p.keyboard.press("Alt+ArrowRight");
  await expect(trigger).toHaveText(/v3\s*Latest/);

  // The list shows every version, newest first, with the open one selected.
  await trigger.click();
  const list = p.getByRole("listbox", { name: "Versions" });
  await expect(list.getByRole("option")).toHaveCount(3);
  await expect(list.getByRole("option").first()).toContainText("Latest");
  await expect(list.getByRole("option", { selected: true })).toContainText("v3");
  await list.getByRole("option").last().click();
  await expect(trigger).toHaveText(/v1\s*of v3/);

  // Compare: the open version is the left side, the chosen one the right.
  await app.locator(".top .pills").getByRole("button", { name: "Compare" }).click();
  const left = app.getByRole("combobox", { name: "Left side" });
  const right = app.getByRole("combobox", { name: "Right side" });
  await expect(left).toHaveText(/v1/);
  await expect(right).toHaveText(/v2/);
  await expect(app.locator(".cmp-tag.left")).toHaveText("v1");
  await expect(app.locator(".cmp-tag.right")).toHaveText("v2");

  // Swap exchanges the sides, and the open version follows the left side.
  await app.getByRole("button", { name: "Swap sides" }).click();
  await expect(left).toHaveText(/v2/);
  await expect(right).toHaveText(/v1/);
  await expect(trigger).toHaveText(/v2\s*of v3/);
  await expect(app.locator(".cmp-tag.left")).toHaveText("v2");
  // S swaps back while the pointer is over the artboard.
  await app.locator('[data-el="viewport"]').hover();
  await p.keyboard.press("s");
  await expect(left).toHaveText(/v1/);
  await expect(right).toHaveText(/v2/);

  // Choosing the right side's version on the left swaps the two.
  await left.click();
  await p.getByRole("option", { name: "v2", exact: true }).click();
  await expect(left).toHaveText(/v2/);
  await expect(right).toHaveText(/v1/);
  // The version picker moves the left side too.
  await trigger.click();
  await p.getByRole("listbox", { name: "Versions" }).getByRole("option").first().click();
  await expect(left).toHaveText(/v3/);
  await expect(trigger).toHaveText(/v3\s*Latest/);
});

test("UI Maker keeps pin labels between frames while the artboard zooms", async ({ page: p }) => {
  test.setTimeout(120_000);
  const { app } = await openUiMaker(p);
  const art = app.locator('[data-el="artboard"]');
  await expect(app.locator(".vtrigger")).toContainText("v1");
  // Two pinned notes.
  for (const [x, y] of [[60, 60], [200, 160]]) {
    await app.getByRole("button", { name: "Pin a note (N)" }).click();
    const box = (await art.boundingBox())!;
    await p.mouse.click(box.x + x, box.y + y);
    await p.keyboard.type(`Note at ${x}`);
    await p.keyboard.press("Enter");
  }
  const labels = app.locator(".plabel");
  await expect(labels).toHaveCount(2);
  await expect(labels.nth(1)).toContainText("Note at 200");
  // Mark the label elements, then zoom: they must be moved, not rebuilt.
  const before = await labels.evaluateAll(els => els.map(el => { (el as HTMLElement & { mark?: number }).mark = 1; return (el as HTMLElement).style.left; }));
  const view = (await app.locator('[data-el="viewport"]').boundingBox())!;
  await p.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  for (let i = 0; i < 4; i++) {
    await p.mouse.wheel(0, -120);
    await p.waitForTimeout(40);
  }
  await p.waitForTimeout(100);
  const after = await labels.evaluateAll(els => els.map(el => ({ mark: (el as HTMLElement & { mark?: number }).mark, left: (el as HTMLElement).style.left })));
  expect(after.map(a => a.mark)).toEqual([1, 1]);
  expect(after.map(a => a.left)).not.toEqual(before);
  // Editing a label's text still rebuilds it with the new title.
  await labels.first().dblclick();
  await p.keyboard.press("Control+A");
  await p.keyboard.type("Renamed");
  await p.keyboard.press("Enter");
  await expect(labels.first()).toContainText("Renamed");
  await expect(labels.first().locator("span[contenteditable]")).toHaveCount(0);
});
