import { expect, test } from "./fixtures";
import Database from "better-sqlite3";
import { LocalDatabase } from "../server/database";
import { emptyWorkspace } from "../src/model";

test("a delayed save renews an expired lease only for its existing holder", async ({}, info) => {
  const path = info.outputPath("delayed.sqlite");
  const db = new LocalDatabase(path);
  const raw = new Database(path);
  try {
    db.acquire("window");
    raw.prepare("UPDATE lease SET expires=0").run();
    db.write("window", 0, emptyWorkspace());
    expect(db.acquire("offline-mcp").owned).toBe(false);
    raw.prepare("UPDATE lease SET expires=0").run();
    expect(db.acquire("offline-mcp").owned).toBe(true);
    expect(() => db.write("window", 1, emptyWorkspace())).toThrow(
      "Another browser",
    );
  } finally {
    raw.close();
    db.close();
  }
});

test("a committed autosave with a stalled response drains the newest edit", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/");
  const field = page.getByRole("textbox", { name: "New task", exact: true });
  let committed!: () => void;
  const first = new Promise<void>((resolve) => {
    committed = resolve;
  });
  await page.route(
    "**/__orvane/storage/state",
    async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      expect((await route.fetch()).ok()).toBe(true);
      committed();
      // SQLite committed. The browser never receives the acknowledgement.
    },
    { times: 1 },
  );
  await field.fill("first edit");
  await first;
  await field.fill("newest edit");
  await expect
    .poll(
      async () => {
        const state = await (
          await page.request.get("/__orvane/storage/state")
        ).json();
        return JSON.stringify(state.data).includes("newest edit");
      },
      { timeout: 25_000 },
    )
    .toBe(true);
  await expect(page.locator("main")).toHaveAttribute("data-editable", "true");
});

test("the first open renews ownership while its initial save is pending", async ({
  page,
}) => {
  let savePending = false;
  let renewedDuringSave = false;
  let started!: () => void;
  const saving = new Promise<void>((resolve) => { started = resolve; });
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/__orvane/storage/lease", (route) => {
    if (savePending) renewedDuringSave = true;
    return route.continue();
  });
  await page.route("**/__orvane/storage/state", async (route) => {
    if (route.request().method() === "PUT") {
      savePending = true;
      started();
      await pending;
      savePending = false;
    }
    await route.continue();
  });
  const opening = page.goto("/");
  try {
    await saving;
    await expect.poll(() => renewedDuringSave, { timeout: 7_000 }).toBe(true);
  } finally {
    resume();
    await opening;
  }
  await expect(page.locator("main")).toHaveAttribute("data-editable", "true");
});
