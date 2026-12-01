import { expect, type Locator } from "@playwright/test";

/** Picks a new chat's project folder through the folder browser: Alt+O from
 * the dock, type the absolute path, Enter. */
export async function chooseProjectFolder(scope: Locator, path: string) {
  const cards = scope.getByRole("group", { name: "Project folder" });
  await cards.getByRole("button", { name: /Other folder|Choose a project folder/ }).first().click();
  const field = scope.getByRole("textbox", { name: "Project folder" });
  await field.fill(path);
  await field.press("Enter");
  await expect(projectFolder(scope)).toHaveAttribute("title", path);
}

/** The project card in use (pinned or the Other card). */
export function projectFolder(scope: Locator) {
  return scope.getByRole("group", { name: "Project folder" }).locator('button.pc-card[aria-pressed="true"]');
}
