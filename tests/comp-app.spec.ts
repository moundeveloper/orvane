import { expect, test } from "./fixtures";
import { join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import { CompService } from "../server/comp";

test.setTimeout(120_000);

// The Comp app reads the same .orvane/comp store the comp_* tools write; in
// test mode each test workspace gets its own folder under .orvane/tests.
async function seed(page: import("@playwright/test").Page) {
  const ns = (await page.context().cookies()).find((c) => c.name === "orvane-test-workspace")!.value;
  const dir = join(resolve(".orvane"), "tests", ns);
  const comps = new CompService(dir);
  await comps.shader("demo", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(.1+.2*(uv.y+.5),.1,.15,1.);}", out: "sky.jpg", width: 320, height: 180 });
  await comps.write("demo", {
    name: "Demo plate",
    duration: 8,
    camera: { scale: 1.04, period: 8, origin: [960, 540] },
    layers: [
      { id: "sky", name: "Sky plate", kind: "image", src: "sky.jpg", depth: 0.4 },
      { id: "glow", name: "Glow", kind: "color", color: "#cf2c55", x: 800, y: 700, w: 320, h: 120, blend: "screen", opacity: 0.6, motion: { pulse: { min: 0.3, max: 0.8, period: 4 } } },
      { id: "title", name: "Title", kind: "text", text: "DEMO", x: 0, y: 120, w: 1920, h: 60, style: "color:#fff;font:40px Georgia;text-align:center" },
    ],
  });
  return { comps, dir };
}

test("Comp app shows the layer stack, edits layers and the camera, and follows AI edits live", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/");
  const { comps, dir } = await seed(page);
  try {
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Comp", exact: true }).click();
    const app = page.locator(".cp").last();
    // Layers list top layer first, like a compositor.
    const rows = app.getByRole("listbox", { name: "Layers" }).getByRole("option");
    await expect(rows).toHaveCount(3, { timeout: 20_000 });
    await expect(rows.locator(".cp-lname")).toHaveText(["Title", "Glow", "Sky plate"]);
    await expect(app.locator(".cp-meta")).toHaveText("1920 × 1080 · 8 s loop · 3 layers");
    // The stage is drawn by the shared player.
    await expect(app.locator(".cp-host .comp-stage [data-layer]")).toHaveCount(3);

    // Select a layer: the inspector shows it and the stage boxes it.
    await rows.nth(1).click();
    await expect(app.locator(".cp-ititle")).toHaveText("Glow");
    await expect(app.locator(".cp-sel")).toBeVisible();
    await expect(app.locator(".cp-motion .cp-mh")).toContainText("Pulse");

    // Hide it with H: the eye flips and comp.json is written.
    await app.focus();
    await page.keyboard.press("h");
    await expect(rows.nth(1)).toHaveClass(/off/);
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "glow")?.visible).toBe(false);
    await rows.nth(1).getByRole("button", { name: "Show Glow" }).click();
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "glow")?.visible).toBe(true);

    // Blend through the custom select; opacity with the slider keys.
    await app.getByRole("combobox", { name: "Blend mode" }).click();
    await page.getByRole("option", { name: "multiply" }).click();
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "glow")?.blend).toBe("multiply");
    await expect(app.locator("[data-layer=glow]")).toHaveCSS("mix-blend-mode", "multiply");
    const opacity = app.getByRole("slider", { name: "Opacity" });
    await opacity.focus();
    await page.keyboard.press("ArrowRight");
    await expect(opacity).toHaveAttribute("aria-valuenow", "0.61");
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "glow")?.opacity).toBe(0.61);

    // C opens the camera: push, period, origin, and each layer's depth.
    await app.locator(".cp-stagewrap").click();
    await page.keyboard.press("c");
    await expect(app.locator(".cp-ititle")).toHaveText("Camera");
    await expect(app.locator(".cp-origin")).toBeVisible();
    await expect(app.locator(".cp-depth")).toHaveCount(3);
    const push = app.getByRole("slider", { name: "Camera push" });
    await push.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await comps.get("demo")).camera?.scale).toBe(1.05);
    await expect(app.locator(".cp-names div.on")).toHaveText("Camera push");

    // Space plays and pauses; arrows step frames.
    await app.locator(".cp-stagewrap").click();
    await page.keyboard.press("Space");
    await expect(app.getByRole("button", { name: "Pause" })).toBeVisible();
    await page.waitForTimeout(600);
    await page.keyboard.press("Space");
    const t1 = await app.locator(".cp-time").textContent();
    expect(t1).not.toMatch(/^0:00\.00/);
    await page.keyboard.press("ArrowRight");
    await expect(app.locator(".cp-time")).not.toHaveText(t1!);

    // An AI's comp_write shows up live, without reloading.
    await rows.nth(2).click();
    await comps.write("demo", { patch: [{ id: "sky", opacity: 0.3 }] });
    await expect(app.getByRole("slider", { name: "Opacity" })).toHaveAttribute("aria-valuenow", "0.3", { timeout: 10_000 });
    await comps.write("demo", { patch: [{ id: "mist", name: "Mist", kind: "color", color: "#fff", opacity: 0.1 }] });
    await expect(rows).toHaveCount(4, { timeout: 10_000 });
    await expect(rows.first().locator(".cp-lname")).toHaveText("Mist");

  } finally {
    await comps.close();
    await rm(join(dir, "comp"), { recursive: true, force: true });
  }
});

test("a comp created while the app is open shows up in the comp picker", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/");
  const { comps, dir } = await seed(page);
  try {
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Comp", exact: true }).click();
    const app = page.locator(".cp").last();
    await expect(app.locator(".cp-meta")).toHaveText("1920 × 1080 · 8 s loop · 3 layers", { timeout: 20_000 });
    // An AI creates another comp; the picker lists it without reopening the app.
    await comps.write("second", { name: "Second plate", layers: [{ id: "bg", kind: "color", color: "#333" }] });
    await page.waitForTimeout(2500);
    await app.getByRole("combobox", { name: "Composition" }).click();
    await page.getByRole("option", { name: "Second plate" }).click();
    await expect(app.locator(".cp-meta")).toHaveText("1920 × 1080 · 12 s loop · 1 layers");
  } finally {
    await comps.close();
    await rm(join(dir, "comp"), { recursive: true, force: true });
  }
});

test("the inspector adds, tunes and removes a warp on an image layer", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/");
  const { comps, dir } = await seed(page);
  try {
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Comp", exact: true }).click();
    const app = page.locator(".cp").last();
    const rows = app.getByRole("listbox", { name: "Layers" }).getByRole("option");
    await expect(rows).toHaveCount(3, { timeout: 20_000 });
    await rows.nth(2).click();
    await expect(app.locator(".cp-ititle")).toHaveText("Sky plate");
    // Add warp: the layer is redrawn on a GPU mesh (a canvas instead of an img) and comp.json gets the defaults.
    await app.getByRole("button", { name: "Add warp" }).click();
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "sky")?.motion?.warp).toMatchObject({ amp: 20, pin: "top" });
    await expect(app.locator("[data-layer=sky] canvas")).toHaveCount(1);
    await expect(app.locator(".cp-motion .cp-mh")).toContainText("Warp");
    // Pin through the custom select, shading with the slider keys.
    await app.getByRole("combobox", { name: "Pinned edge" }).click();
    await page.getByRole("option", { name: "Pinned left" }).click();
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "sky")?.motion?.warp?.pin).toBe("left");
    const shade = app.getByRole("slider", { name: "Fold shading" });
    await shade.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "sky")?.motion?.warp?.shade).toBe(0.26);
    // Remove: back to a plain image.
    await app.getByRole("button", { name: "Remove warp" }).click();
    await expect.poll(async () => (await comps.get("demo")).layers.find((l) => l.id === "sky")?.motion?.warp).toBeUndefined();
    await expect(app.locator("[data-layer=sky] img")).toHaveCount(1);
  } finally {
    await comps.close();
    await rm(join(dir, "comp"), { recursive: true, force: true });
  }
});
