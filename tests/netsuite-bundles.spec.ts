// NetSuite Bundles view end to end, with the NetSuite bridge mocked: the
// list, a bundle's components, the compare with another environment, a
// Convert to SDF Project run watched to completion, and the SDF project.
import { test, expect } from "./fixtures";
import { toBase64, writeZip } from "../src/netsuiteSdf";

const text = (value: string) => new TextEncoder().encode(value);

test("Bundles: list, components, compare, SDF conversion and the SDF project", async ({ page }, info) => {
  test.setTimeout(150_000);
  const zip = await writeZip([
    { path: "FileCabinet/SuiteScripts/CTK_Ritenuta/ctk_mr_ritenuta_pay.js", directory: false, bytes: text("/**\n * @NApiVersion 2.1\n * @NScriptType MapReduceScript\n */\ndefine([], () => ({}));\n") },
    { path: "Objects/customscript_ctk_mr_ritenuta_pay.xml", directory: false, bytes: text('<mapreducescript scriptid="customscript_ctk_mr_ritenuta_pay"><name>CTK MR Ritenuta Payments</name></mapreducescript>') },
    { path: "Objects/customrecord_ctk_rit_code.xml", directory: false, bytes: text('<customrecordtype scriptid="customrecord_ctk_rit_code"><recordname>CTK Ritenuta Code</recordname></customrecordtype>') },
    { path: "deploy.xml", directory: false, bytes: text("<deploy><configuration><path>~/AccountConfiguration/*</path></configuration></deploy>") },
  ]);
  const archive = toBase64(new Uint8Array(await zip.arrayBuffer()));
  await page.addInitScript((archive) => {
    localStorage.setItem("orvane.examples.v1", "installed");
    const w = window as any;
    w.netSuiteCalls = [];
    w.converted = false;
    const sb1 = "https://123-sb1.app.netsuite.com",
      prod = "https://123.app.netsuite.com";
    w.orvaneDesktop = {
      netsuite: {
        tabs: async () => [
          { id: sb1, label: "123-sb1.app.netsuite.com", status: "ready", count: 1 },
          { id: prod, label: "123.app.netsuite.com", status: "ready", count: 1 },
        ],
        run: async (id: string, op: string, args: any) => {
          w.netSuiteCalls.push({ id, op, args });
          if (op === "bundles")
            return {
              csv:
                args.bundleType === "I"
                  ? "Installed Bundles\nName,Bundle ID,Version,App ID,Abstract,Created By,Created On,Last Update\nItaly Localization,303904,3.11.0,com.netsuite.italylocalization,Italian statutory reports and tax codes,Oracle NetSuite,09/05/2022,24/11/2026\n"
                  : "Created Bundles\nName,Bundle ID,Version,App ID,Abstract,Created By,Created On,Last Update\nCTK Ritenuta d'Acconto,412345,2.1.0,com.consitek.ritenuta,\"Withholding tax on vendor bills, payments and certificates\",A. Sabri,14/03/2025,28/11/2026\nCTK SwissQR Invoicing,418907,1.0.6,com.consitek.swissqr,Swiss QR-bill PNG and batch print,A. Sabri,22/09/2025,21/11/2026\n",
            };
          if (op === "bundle-contents")
            return {
              csv: [
                "Name,ID,Referenced By,Locked",
                "Scripts,,,",
                "Map/Reduce Script,,,",
                "CTK MR Ritenuta Payments,customscript_ctk_mr_ritenuta_pay,,T",
                "Suitelet,,,",
                "CTK SL Ritenuta Certificate,customscript_ctk_sl_rit_certificate,,",
                "Custom Fields,,,",
                "Transaction Body Field,,,",
                "Ritenuta code,custbody_ctk_rit_code,CTK UE Ritenuta Bill,T",
                "Custom Records,,,",
                "Custom Record Type,,,",
                "CTK Ritenuta Code,customrecord_ctk_rit_code,Ritenuta code,",
              ].join("\n"),
            };
          const file = (lastModified: string) => ({ exists: true, fileId: 88412, fileName: `sdf_conversion_${args.bundleId}.zip`, fileSize: 188600, lastModified });
          if (op === "bundle-sdf-file") return file(w.converted ? "2026-12-01 09:41:07" : "2026-11-28 14:02:37");
          if (op === "bundle-sdf-status") return { buttonFound: true, disabled: false, canConvert: true, inProgress: false };
          if (op === "bundle-sdf-convert") {
            setTimeout(() => (w.converted = true), 1000);
            return { bundleId: args.bundleId, started: true };
          }
          if (op === "bundle-sdf-archive") return { ...file("2026-12-01 09:41:07"), base64: archive };
          if (op === "bundle-lookup") {
            if (id === prod)
              return {
                found: {
                  customscript_ctk_mr_ritenuta_pay: { table: "script", id: 2174 },
                  custbody_ctk_rit_code: { table: "customfield", id: null },
                  customrecord_ctk_rit_code: { table: "customrecordtype", id: 31 },
                },
                unchecked: [],
              };
            return { found: { customscript_ctk_mr_ritenuta_pay: { table: "script", id: 2174 } }, unchecked: [] };
          }
          if (op === "scripts") return { rows: [], total: 0, accountTotal: 0, typeCounts: [] };
          return { rows: [] };
        },
      },
    };
  }, archive);
  await page.goto("/");
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("button", { name: "Create NetSuite app" }).click();
  const workspace = page.locator(".ns-workspace");
  await workspace.getByRole("combobox", { name: "NetSuite environment" }).click();
  await page.getByRole("option", { name: /123-sb1/ }).click();
  await workspace.locator(".ns-home").first().getByRole("button", { name: /Installed and created bundles/ }).click();
  const bundles = workspace.getByRole("region", { name: "Bundles" });

  // List: both types, toggles, search, and the selected bundle beside it.
  const list = bundles.getByRole("listbox", { name: "Bundles" });
  await expect(list.getByRole("option")).toHaveCount(3);
  await bundles.getByRole("group", { name: "Bundle types" }).getByRole("button", { name: /Installed/ }).click();
  await expect(list.getByRole("option")).toHaveCount(1);
  await bundles.getByRole("group", { name: "Bundle types" }).getByRole("button", { name: /Installed/ }).click();
  await bundles.getByRole("textbox", { name: "Search bundles" }).fill("withholding");
  await expect(list.getByRole("option")).toHaveCount(1);
  await bundles.getByRole("textbox", { name: "Search bundles" }).fill("");
  await list.getByRole("option", { name: "CTK Ritenuta d'Acconto" }).click();
  const side = bundles.getByRole("complementary", { name: "Selected bundle" });
  await expect(side.getByText("com.consitek.ritenuta")).toBeVisible();
  await expect(side.getByText("sdf_conversion_412345.zip")).toBeVisible();
  await expect(side.locator(".bn-bar-r").filter({ hasText: "Scripts" })).toContainText("2");
  await page.screenshot({ path: info.outputPath("bundles-list.png") });

  // Bundle: categories, subcategories and locked components.
  await list.getByRole("option", { name: "CTK Ritenuta d'Acconto" }).dblclick();
  const rows = bundles.getByRole("listbox", { name: "Bundle components" });
  await expect(rows.getByRole("option")).toHaveCount(4);
  await expect(rows.getByText("Map/Reduce Script")).toBeVisible();
  await expect(rows.getByRole("option", { name: "CTK MR Ritenuta Payments" })).toContainText("Yes");
  await bundles.getByRole("tab", { name: /Custom Fields/ }).click();
  await expect(rows.getByRole("option")).toHaveCount(1);
  await bundles.getByRole("tab", { name: /All/ }).click();

  // Compare with production: one component is missing there.
  await bundles.getByRole("button", { name: "Compare" }).click();
  await bundles.getByRole("listbox", { name: "Compare with" }).getByRole("option", { name: /123\.app/ }).click();
  await expect(rows.getByRole("option", { name: "CTK SL Ritenuta Certificate" })).toContainText("Missing");
  await expect(rows.getByRole("option", { name: "CTK MR Ritenuta Payments" })).toContainText("Present");
  await expect(bundles.locator(".bn-foot")).toContainText("123 · 3 present · 1 missing");

  // Convert to SDF: watched until the archive's lastModified moves.
  await bundles.getByRole("button", { name: "Convert to SDF project" }).click();
  await expect(bundles.getByRole("status").filter({ hasText: "Converting to SDF" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("bundles-converting.png") });
  const recent = bundles.locator(".bn-job").first();
  await expect(recent).toContainText("Updated", { timeout: 15_000 });
  await expect(bundles.getByRole("list", { name: "Conversion steps" })).toContainText("sdf_conversion_412345.zip");
  await page.screenshot({ path: info.outputPath("bundles-bundle.png") });

  // SDF project: generated manifest with its features, and a source opens its file.
  await bundles.getByRole("button", { name: "Open SDF project" }).click();
  const tree = bundles.getByRole("tree", { name: "SDF project files" });
  await expect(tree.getByRole("treeitem", { name: /manifest\.xml/ })).toContainText("Generated");
  await expect(bundles.locator(".bn-cnt.req")).toHaveText("2 required");
  await expect(bundles.locator(".bn-code .cm-content")).toContainText("SERVERSIDESCRIPTING");
  await bundles.getByRole("button", { name: /CUSTOMRECORDS/ }).click();
  await page.screenshot({ path: info.outputPath("bundles-sdf.png") });
  await bundles.getByRole("listbox", { name: "Files that need CUSTOMRECORDS" }).getByRole("option").first().click();
  await expect(tree.getByRole("treeitem", { name: /customrecord_ctk_rit_code\.xml/ })).toHaveAttribute("aria-selected", "true");
  await expect(bundles.locator(".bn-code .cm-content")).toContainText("CTK Ritenuta Code");
  // Two bundle objects (the Suitelet and the body field) have no Objects/ XML.
  await expect(bundles.getByRole("complementary", { name: "SDF project" })).toContainText("2 of 4 not in the project");

  // Esc goes back one level at a time.
  await tree.focus();
  await page.keyboard.press("Escape");
  await expect(rows).toBeVisible();
  await rows.focus();
  await page.keyboard.press("Escape");
  await expect(list).toBeVisible();
  await expect(list.getByRole("option", { name: "CTK Ritenuta d'Acconto" })).toHaveAttribute("aria-selected", "true");

  // Enter on a script component opens it in Scripts, by its internal ID here.
  await page.keyboard.press("Enter");
  await rows.getByRole("option", { name: "CTK MR Ritenuta Payments" }).click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).netSuiteCalls.some(
          (c: any) => c.op === "bundle-lookup" && c.id.includes("sb1") && c.args.objectIds.join() === "customscript_ctk_mr_ritenuta_pay",
        ),
      ),
    )
    .toBe(true);
  await expect(bundles).toHaveCount(0);
  await expect(workspace.locator(".ns-scripts")).toBeVisible();
});
