import { test, expect, _electron as electron } from "@playwright/test";
import { createServer } from "node:http";

// Ctrl+M in a NetSuite Browser page opens Orvane's NetSuite search over the
// page (Magic NetSuite's page palette); Esc closes it. On other sites Ctrl+M
// stays the page's own key.
test("Ctrl+M opens the NetSuite search on NetSuite pages only", async ({}, info) => {
  test.setTimeout(120_000);
  const site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      "<!doctype html><title>Invoice INV-104</title>" +
        "<script>function nlapiGetRecordType(){return 'invoice'}function nlapiGetRecordId(){return '104'}</script>" +
        "<h1>Invoice INV-104</h1>",
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const address = site.address();
  if (!address || typeof address === "string") throw Error("Fixture port unavailable");
  // A NetSuite account host mapped to the local fixture.
  const host = "1234567-sb1.app.netsuite.com";
  const netsuiteUrl = `http://${host}:${address.port}/app/accounting/transactions/custinvc.nl?id=104`;
  const otherUrl = `http://127.0.0.1:${address.port}/`;
  const data = info.outputPath("data");
  const app = await electron.launch({
    args: ["electron/main.mjs", `--host-resolver-rules=MAP ${host} 127.0.0.1`],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      ORVANE_PORT: "5222",
      ORVANE_DATA_DIR: data,
      ORVANE_MCP_STATE_DIR: data,
      ORVANE_USER_DATA: info.outputPath("profile"),
    },
  });
  const pressCtrlM = (url: string) =>
    app.evaluate(({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL() === url);
      if (!guest) return false;
      guest.focus();
      guest.sendInputEvent({ type: "keyDown", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
      guest.sendInputEvent({ type: "keyUp", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
      return true;
    }, url);
  try {
    const page = await app.firstWindow();
    await expect(page.locator('main[data-ready="true"]')).toBeVisible({ timeout: 60000 });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Browser", exact: true }).click();
    const browser = page.locator(".browser-view");
    const widget = browser.getByRole("dialog", { name: "NetSuite search" });

    // Another site: Ctrl+M does nothing in Orvane.
    await browser.getByRole("textbox", { name: "Address" }).fill(otherUrl);
    await browser.getByRole("textbox", { name: "Address" }).evaluate((el) => (el as HTMLInputElement).form!.requestSubmit());
    await expect(browser.locator(".browser-tab.active")).toContainText("Invoice", { timeout: 15000 });
    await expect.poll(() => pressCtrlM(otherUrl), { timeout: 15000 }).toBe(true);
    await page.waitForTimeout(800);
    await expect(widget).toHaveCount(0);

    // A NetSuite page: Ctrl+M inside the page opens the search, focused.
    await browser.getByRole("textbox", { name: "Address" }).fill(netsuiteUrl);
    await browser.getByRole("textbox", { name: "Address" }).evaluate((el) => (el as HTMLInputElement).form!.requestSubmit());
    await expect
      .poll(
        async () => {
          await pressCtrlM(netsuiteUrl);
          return widget.count();
        },
        { timeout: 15000, intervals: [1000] },
      )
      .toBe(1);
    const field = widget.getByRole("combobox");
    await expect(field).toBeFocused();
    await expect(widget.getByRole("toolbar", { name: "Search in" }).getByRole("button", { name: /Custom records/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath("netsuite-find.png") });
    await field.press("Escape");
    await expect(widget).toHaveCount(0);

    // Ctrl+M again opens it; a second Ctrl+M from the widget closes it.
    await expect
      .poll(
        async () => {
          await pressCtrlM(netsuiteUrl);
          return widget.count();
        },
        { timeout: 15000, intervals: [1000] },
      )
      .toBe(1);
    await expect(field).toBeFocused();
    await page.keyboard.press("Control+m");
    await expect(widget).toHaveCount(0);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
  }
});

// Address bar navigation submits its form: Playwright's Enter keypress to the
// Browser can stall while a webview guest starts navigating.

// Suitelets in the NetSuite search (Magic NetSuite's starred Suitelets): a
// Suitelet page is saved with its parameters, stays saved for the account
// (workspace.sqlite), reopens from any NetSuite page, and Ctrl+D removes it.
test("Ctrl+M saves a Suitelet page and opens it again", async ({}, info) => {
  test.setTimeout(150_000);
  const site = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    const suitelet = request.url?.startsWith("/app/site/hosting/scriptlet.nl");
    response.end(
      suitelet
        ? "<!doctype html><title>Vendor approvals</title><h1>Vendor approvals</h1>"
        : "<!doctype html><title>Home</title><h1>Home</h1>",
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const address = site.address();
  if (!address || typeof address === "string") throw Error("Fixture port unavailable");
  const host = "1234567-sb1.app.netsuite.com";
  const origin = `http://${host}:${address.port}`;
  // A session parameter is dropped; the Suitelet's own parameter stays.
  const suiteletUrl = `${origin}/app/site/hosting/scriptlet.nl?script=5009&deploy=1&subsidiary=3&compid=1234567_SB1`;
  const savedUrl = `${origin}/app/site/hosting/scriptlet.nl?deploy=1&script=5009&subsidiary=3`;
  const homeUrl = `${origin}/app/accounting/transactions/custinvc.nl?id=104`;
  const data = info.outputPath("data");
  const app = await electron.launch({
    args: ["electron/main.mjs", `--host-resolver-rules=MAP ${host} 127.0.0.1`],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      ORVANE_PORT: "5222",
      ORVANE_DATA_DIR: data,
      ORVANE_MCP_STATE_DIR: data,
      ORVANE_USER_DATA: info.outputPath("profile"),
    },
  });
  const openWidget = (url: string) =>
    expect
      .poll(
        async () => {
          await app.evaluate(({ webContents }, url) => {
            const guest = webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL() === url);
            if (!guest) return;
            guest.focus();
            guest.sendInputEvent({ type: "keyDown", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
            guest.sendInputEvent({ type: "keyUp", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
          }, url);
          return page.locator(".browser-view").getByRole("dialog", { name: "NetSuite search" }).count();
        },
        { timeout: 15000, intervals: [1000] },
      )
      .toBe(1);
  const page = await app.firstWindow();
  try {
    await expect(page.locator('main[data-ready="true"]')).toBeVisible({ timeout: 60000 });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Browser", exact: true }).click();
    const browser = page.locator(".browser-view");
    const widget = browser.getByRole("dialog", { name: "NetSuite search" });
    const address = browser.getByRole("textbox", { name: "Address" });

    // On the Suitelet page: Enter on "This Suitelet" saves it.
    await address.fill(suiteletUrl);
    await browser.getByRole("textbox", { name: "Address" }).evaluate((el) => (el as HTMLInputElement).form!.requestSubmit());
    await expect(browser.locator(".browser-tab.active")).toContainText("Vendor approvals", { timeout: 15000 });
    const pageUrl = await app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().find((w) => w.getType() === "webview")!.getURL(),
    );
    await openWidget(pageUrl);
    const options = widget.getByRole("option");
    await expect(options.first()).toContainText("Enter saves this page");
    await page.keyboard.press("Enter");
    const saved = options.filter({ hasText: "Script 5009 · deploy 1 · 1 parameter" });
    await expect(saved).toContainText("Vendor approvals");
    await expect(options.first()).toContainText("Saved");
    await page.screenshot({ path: info.outputPath("suitelet-saved.png") });
    await page.keyboard.press("Escape");
    await expect(widget).toHaveCount(0);

    // From another NetSuite page: the saved Suitelet is listed; Enter opens it in this tab.
    // Loaded straight in the tab: Playwright's key events to the Browser can stall
    // while its guest page is navigating.
    await app.evaluate(({ webContents }, url) => {
      void webContents.getAllWebContents().find((w) => w.getType() === "webview")!.loadURL(url);
    }, homeUrl);
    await expect(browser.locator(".browser-tab.active")).toContainText("Home", { timeout: 15000 });
    await openWidget(homeUrl);
    await expect(widget.getByText("Saved Suitelets")).toBeVisible();
    await widget.getByRole("button", { name: /^Suitelets/ }).click();
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Vendor approvals");
    await page.keyboard.press("Enter");
    await expect(widget).toHaveCount(0);
    await expect(browser.locator(".browser-tab.active")).toContainText("Vendor approvals", { timeout: 15000 });
    await expect
      .poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === "webview")!.getURL()))
      .toBe(savedUrl);

    // Ctrl+D on the saved Suitelet removes it.
    await openWidget(savedUrl);
    await expect(widget.getByText("Saved Suitelets")).toBeVisible();
    await widget.getByRole("combobox").fill("vendor");
    await expect(saved).toBeVisible();
    await page.keyboard.press("Control+d");
    await expect(widget.getByText("Saved Suitelets")).toHaveCount(0);
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
  }
});

// Record Find: Tab picks the matching record type even when a script result is
// highlighted (it used to move focus to the buttons below), and a record's
// vendor and memo show in full. NetSuite answers come from a stand-in for the
// main-process bridge.
test("Ctrl+M Tab finds records of the typed type and shows global hits", async ({}, info) => {
  test.setTimeout(120_000);
  const site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>Home</title><h1>Home</h1>");
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const address = site.address();
  if (!address || typeof address === "string") throw Error("Fixture port unavailable");
  const host = "1234567-sb1.app.netsuite.com";
  const homeUrl = `http://${host}:${address.port}/app/accounting/transactions/custinvc.nl?id=104`;
  const data = info.outputPath("data");
  const app = await electron.launch({
    args: ["electron/main.mjs", `--host-resolver-rules=MAP ${host} 127.0.0.1`],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      ORVANE_PORT: "5222",
      ORVANE_DATA_DIR: data,
      ORVANE_MCP_STATE_DIR: data,
      ORVANE_USER_DATA: info.outputPath("profile"),
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('main[data-ready="true"]')).toBeVisible({ timeout: 60000 });
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("orvane:netsuite-run");
      ipcMain.handle("orvane:netsuite-run", (_event, _id, operation: string, args: { sql?: string; keywords?: string } = {}) => {
        if (operation === "record-types")
          return { types: [{ id: "vendorbill", name: "Vendor Bill", custom: false }, { id: "invoice", name: "Invoice", custom: false }] };
        if (operation === "global-search")
          return { rows: [{ id: 35610, recordType: "vendorbill", name: "PJ03985180", type: "Bill", info1: "VN000006 Kuwait Petroleum s.p.a.", info2: "" }], total: 1 };
        if (operation === "query") {
          const sql = args.sql ?? "";
          if (sql.includes("FROM transaction") && sql.toLowerCase().includes("meinbership"))
            return {
              rows: [{ id: 12706, tranid: "1166332", entity: "VN000029 Oracle Software (Schweiz) GmbH", trandate: "31 January, 2019", status: "Bill : Paid In Full", amount: -523.43, currency: "CHF", otherrefnum: null, memo: "OPN - Silver Meinbership Fee" }],
              totalCount: 1,
            };
          if (sql.includes("FROM script s"))
            return { rows: [{ id: 1, name: "Vendor bill approval", scriptid: "customscript_vb_approval", scripttype: "USEREVENT" }], totalCount: 1 };
          return { rows: [], totalCount: 0 };
        }
        throw Error("Not in this test.");
      });
    });
    await page.getByRole("button", { name: "Workspace options" }).click();
    await page.getByRole("button", { name: "Create Browser", exact: true }).click();
    const browser = page.locator(".browser-view");
    await browser.getByRole("textbox", { name: "Address" }).fill(homeUrl);
    await browser.getByRole("textbox", { name: "Address" }).evaluate((el) => (el as HTMLInputElement).form!.requestSubmit());
    await expect(browser.locator(".browser-tab.active")).toContainText("Home", { timeout: 15000 });
    const widget = browser.getByRole("dialog", { name: "NetSuite search" });
    await expect
      .poll(
        async () => {
          await app.evaluate(({ webContents }, url) => {
            const guest = webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL() === url);
            if (!guest) return;
            guest.focus();
            guest.sendInputEvent({ type: "keyDown", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
            guest.sendInputEvent({ type: "keyUp", keyCode: "M", modifiers: ["control"] } as Electron.KeyboardInputEvent);
          }, homeUrl);
          return widget.count();
        },
        { timeout: 15000, intervals: [1000] },
      )
      .toBe(1);
    const field = widget.getByRole("combobox");
    await field.pressSequentially("vendor bill");
    const options = widget.getByRole("option");
    // A script comes first and is highlighted; Tab still picks the record type.
    await expect(options.first()).toContainText("Vendor bill approval");
    await expect(options.filter({ hasText: "find records" })).toContainText("Vendor Bill");
    // Global Search hits have their own section.
    await expect(widget.getByText("NetSuite global search")).toBeVisible();
    await expect(options.filter({ hasText: "PJ03985180" })).toContainText("Kuwait Petroleum");
    await page.keyboard.press("Tab");
    await expect(widget.getByRole("button", { name: /Vendor Bill/ })).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await field.pressSequentially("meinbership");
    const bill = options.filter({ hasText: "1166332" });
    await expect(bill).toContainText("OPN - Silver Meinbership Fee");
    // The memo is not cut off.
    const cut = await bill.locator(".pf-tx > span").evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1);
    expect(cut).toBe(false);
    // The Global Search hit of this type joins the list.
    await expect(options.filter({ hasText: "PJ03985180" })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("record-find.png") });
  } finally {
    await app.close();
    site.closeAllConnections();
    site.close();
  }
});
