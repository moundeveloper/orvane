import { expect, test } from "./fixtures";

test("failed autosaves retry without making the editor read-only", async ({
  page,
}) => {
  await page.goto("/");
  let failures = 0;
  await page.route("**/__orvane/storage/state", async (route) => {
    if (route.request().method() === "PUT" && failures++ < 2)
      return route.fulfill({
        status: 503,
        json: { error: "temporary database failure" },
      });
    return route.continue();
  });
  await page
    .getByRole("textbox", { name: "New task", exact: true })
    .fill("retry this draft");
  await expect
    .poll(
      async () => {
        const state = await (
          await page.request.get("/__orvane/storage/state")
        ).json();
        return JSON.stringify(state.data).includes("retry this draft");
      },
      { timeout: 12_000 },
    )
    .toBe(true);
  expect(failures).toBeGreaterThanOrEqual(3);
  await expect(page.locator("main")).toHaveAttribute("data-editable", "true");
});

test("a successor's revision and an unsaved local edit survive automatic reacquisition", async ({
  page,
}) => {
  await page.goto("/");
  const request = page.request;
  const url = "/__orvane/storage/";
  const other = { client: "00000000-0000-4000-8000-000000000001" };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let intercepted!: (client: string) => void;
  const client = new Promise<string>((resolve) => {
    intercepted = resolve;
  });
  await page.route(
    "**/__orvane/storage/state",
    async (route) => {
      intercepted(route.request().postDataJSON().client);
      await pending;
      await route.continue();
    },
    { times: 1 },
  );
  const field = page.getByRole("textbox", { name: "New task", exact: true });
  await field.fill("local draft");
  await request.post(url + "release", { data: { client: await client } });
  expect(
    (await (await request.post(url + "lease", { data: other })).json()).owned,
  ).toBe(true);
  const state = await (await request.get(url + "state")).json();
  state.data.apps[0].name = "Other writer";
  expect(
    (
      await request.put(url + "state", {
        data: { ...other, expectedRevision: state.revision, data: state.data },
      })
    ).ok(),
  ).toBe(true);
  release();
  await expect(page.locator("main")).toHaveAttribute("data-editable", "false");
  await request.post(url + "release", { data: other });
  await expect(page.locator("main")).toHaveAttribute("data-editable", "true");
  await expect(field).toHaveValue("local draft");
  await expect
    .poll(async () => {
      const saved = await (await request.get(url + "state")).json();
      return (
        saved.data.apps[0].name === "Other writer" &&
        JSON.stringify(saved.data).includes("local draft")
      );
    })
    .toBe(true);
  expect((await (await request.get(url + "snapshot")).json()).data).toEqual(
    state.data,
  );
});

test("a stale revision keeps the visible edit and checkpoints the conflicting value", async ({
  page,
}) => {
  await page.goto("/");
  const request = page.request;
  const url = "/__orvane/storage/";
  let conflict = 0;
  await page.route(
    "**/__orvane/storage/state",
    async (route) => {
      const save = route.request().postDataJSON();
      const editor = { client: save.client };
      const other = { client: "00000000-0000-4000-8000-000000000002" };
      // A short-lived offline writer finishes between browser heartbeats.
      await request.post(url + "release", { data: editor });
      expect(
        (await (await request.post(url + "lease", { data: other })).json())
          .owned,
      ).toBe(true);
      const shared = await (await request.get(url + "state")).json();
      const input = shared.data.apps
        .flatMap((app: { blocks: { kind: string }[] }) => app.blocks)
        .find((block: { label: string }) => block.label === "New task");
      input.value = "other edit";
      expect(
        (
          await request.put(url + "state", {
            data: {
              ...other,
              expectedRevision: shared.revision,
              data: shared.data,
            },
          })
        ).ok(),
      ).toBe(true);
      await request.post(url + "release", { data: other });
      expect(
        (await (await request.post(url + "lease", { data: editor })).json())
          .owned,
      ).toBe(true);
      const response = await route.fetch();
      conflict = response.status();
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const field = page.getByRole("textbox", { name: "New task", exact: true });
  await field.fill("my visible edit");
  await expect.poll(() => conflict).toBe(409);
  await expect
    .poll(async () =>
      JSON.stringify((await (await request.get(url + "state")).json()).data),
    )
    .toContain("my visible edit");
  await expect(field).toHaveValue("my visible edit");
  expect(
    JSON.stringify((await (await request.get(url + "snapshot")).json()).data),
  ).toContain("other edit");
});
