import { test, expect, type BrowserContext } from "./fixtures";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const base = "/__orvane/agents/";
const sessionId = "22222222-2222-4222-8222-222222222222";

async function fixture(context: BrowserContext) {
  const namespace = (await context.cookies()).find((cookie) => cookie.name === "orvane-test-workspace")!.value;
  const directory = join(process.cwd(), ".orvane", "tests", namespace);
  const project = join(directory, "project");
  await mkdir(project, { recursive: true });
  await copyFile(join(process.cwd(), "tests/helpers/agent-cli.cjs"), join(directory, "agent-cli.cjs"));
  const api = async (op: string, data: object = {}, status = 200) => {
    const readOnly = ["inspect-run", "sessions", "read", "runs", "claude-profiles"].includes(op);
    const response = await context.request.post(base + op, {
      data, headers: { Connection: "close" }, maxRetries: readOnly ? 2 : 0,
    });
    const result = await response.json();
    expect(response.status(), JSON.stringify(result)).toBe(status);
    return result;
  };
  return { directory, project, api };
}

// An open chat whose account ran out can go on with another subscription.
test("an open Claude chat continues on another account from a copy of its transcript", async ({ page, context }) => {
  test.setTimeout(240_000);
  const { directory, project, api } = await fixture(context);
  const source = join(directory, "claude-projects", "test-project", `${sessionId}.jsonl`);
  await mkdir(join(directory, "claude-projects", "test-project"), { recursive: true });
  const original = JSON.stringify({
    type: "user", sessionId, cwd: project, timestamp: new Date().toISOString(), message: { content: "Default chat out of usage" },
  }) + "\n";
  await writeFile(source, original);
  const initial = await api("claude-profiles");
  const added = await api("claude-profile-add", { id: initial.draft.id, name: "Work" });
  const work = added.profiles.find((p: any) => p.id === added.added);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("orvane.examples.v1", "installed"));
  await page.goto("/");
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Create Agent sessions", exact: true }).click();
  const app = page.locator(".agent-sessions-app").first();
  await expect(app).toBeVisible({ timeout: 30_000 });
  try {
    await app.getByRole("button", { name: /Default chat out of usage/ }).first().click();
    const trigger = app.locator(".ap-trigger");
    await expect(trigger).toContainText("Default");
    await trigger.click();
    await page.getByRole("listbox", { name: "Claude account for this chat", exact: true })
      .getByRole("option", { name: /Work/ }).click();
    await expect(trigger).toContainText("Work");
    const composer = app.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill("Go on with Work");
    const started = page.waitForRequest((request) => request.url().endsWith(base + "start"), { timeout: 15_000 });
    await composer.press("Enter");
    expect((await started).postDataJSON().target.profileId).toBe(work.id);
    const copy = join(work.folder, "projects", "test-project", `${sessionId}.jsonl`);
    let runId = "";
    await expect.poll(async () => {
      const run = (await api("runs")).runs.find((r: any) => r.title === "Go on with Work");
      runId = run?.id ?? "";
      return run?.profileId;
    }, { timeout: 30_000 }).toBe(work.id);
    await expect.poll(async () => (await api("inspect-run", { id: runId })).permissions.length, { timeout: 30_000 }).toBe(1);
    const inputs = (await readFile(join(directory, "inputs.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const input = inputs.find((item) => item.message === "Go on with Work");
    expect(input.configDir).toBe(work.folder);
    expect(input.args[input.args.indexOf("--resume") + 1]).toBe(copy);
    // The original stays in Default untouched; the chat now runs on Work.
    expect(await readFile(source, "utf8")).toBe(original);
    await expect(app.locator(".cs-acct-lock, .ap-trigger").first()).toContainText("Work");
    expect(errors).toEqual([]);
  } finally {
    for (const run of (await api("runs")).runs) if (["running", "stopping"].includes(run.status)) await api("stop", { id: run.id });
  }
});
