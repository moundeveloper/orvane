import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

// The Scripts view's paging options must reach the code run in NetSuite;
// the options object is copied field by field, so a missing field is dropped.
test("scripts page options reach the NetSuite page code", async () => {
  const host = { id: 12, getURL: () => "http://localhost:5173/", isDestroyed: () => false };
  let code = "";
  (globalThis as any).__scriptsPagingTest = { ipcMain: { handle: () => {} }, webContents: {} };
  const source = (await readFile(resolve("electron/netsuite.mjs"), "utf8")).replace(
    'import { ipcMain, webContents } from "electron";',
    "const { ipcMain, webContents } = globalThis.__scriptsPagingTest;",
  );
  const module = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const service = module.setupNetSuite(
    (url: string) => url === host.getURL(),
    {},
    {
      reload: async () => false,
      acquire: async () => ({
        contents: {
          executeJavaScript: async (text: string) => {
            code = text;
            return '{"result":{"rows":[]}}';
          },
        },
        release: () => {},
      }),
    },
    { sessionEpoch: () => 1 },
  );
  const args = { page: 2, search: "ritenuta", types: ["MAPREDUCE"], ids: [7, 9], order: "owner", descending: true };
  await service.run(host, "https://123.app.netsuite.com", "scripts", args);
  const input = JSON.parse(/const input = (\{.*?\});\n/s.exec(code)![1]!);
  assert.deepEqual(
    { page: input.options.page, search: input.options.search, types: input.options.types, ids: input.options.ids, order: input.options.order, descending: input.options.descending },
    args,
  );
});

// Typing a search queues page requests; only the newest waiting one may run.
test("a newer scripts page request replaces one still waiting in the queue", async () => {
  const host = { id: 13, getURL: () => "http://localhost:5173/", isDestroyed: () => false };
  const searches: string[] = [];
  let unblock: () => void = () => {};
  const blocked = new Promise<void>((resolve) => (unblock = resolve));
  (globalThis as any).__scriptsQueueTest = { ipcMain: { handle: () => {} }, webContents: {} };
  const source = (await readFile(resolve("electron/netsuite.mjs"), "utf8")).replace(
    'import { ipcMain, webContents } from "electron";',
    "const { ipcMain, webContents } = globalThis.__scriptsQueueTest;",
  );
  const module = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const service = module.setupNetSuite(
    (url: string) => url === host.getURL(),
    {},
    {
      reload: async () => false,
      acquire: async () => ({
        contents: {
          executeJavaScript: async (text: string) => {
            searches.push(JSON.parse(/const input = (\{.*?\});\n/s.exec(text)![1]!).options.search);
            if (searches.length === 1) await blocked;
            return '{"result":{"rows":[]}}';
          },
        },
        release: () => {},
      }),
    },
    { sessionEpoch: () => 1 },
  );
  const origin = "https://123.app.netsuite.com";
  const first = service.run(host, origin, "scripts", { page: 0, search: "r" });
  await new Promise((r) => setTimeout(r, 20));
  const second = service.run(host, origin, "scripts", { page: 0, search: "ri" });
  const third = service.run(host, origin, "scripts", { page: 0, search: "rit" });
  unblock();
  await first;
  await assert.rejects(second, { superseded: true });
  await third;
  assert.deepEqual(searches, ["r", "rit"]);
});
