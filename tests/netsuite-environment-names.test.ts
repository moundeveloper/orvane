import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

// The NetSuite app's environment list carries account names, read like the
// Browser's environment menu, and looks each account up only once.
test("environment list includes account names from the role selector lookup", async () => {
  const handlers = new Map<string, (...args: any[]) => any>();
  (globalThis as any).__environmentNamesTest = {
    ipcMain: { handle: (name: string, fn: any) => handlers.set(name, fn) },
    webContents: {},
  };
  const source = (await readFile(resolve("electron/netsuite.mjs"), "utf8")).replace(
    'import { ipcMain, webContents } from "electron";',
    "const { ipcMain, webContents } = globalThis.__environmentNamesTest;",
  );
  const module = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const lookups: string[] = [];
  module.setupNetSuite(
    () => true,
    {},
    {
      environments: async () => [
        { id: "a", origin: "https://4027610.app.netsuite.com", label: "4027610.app.netsuite.com", status: "ready" },
        { id: "b", origin: "https://4027610-sb1.app.netsuite.com", label: "4027610-sb1.app.netsuite.com", status: "ready" },
        { id: "c", origin: "https://1964539.app.netsuite.com", label: "1964539.app.netsuite.com", status: "sign-in required" },
      ],
    },
    {
      accountEnvironments: async (origin: string) => {
        lookups.push(origin);
        return [
          { origin: "https://4027610.app.netsuite.com", name: "Consitek" },
          { origin: "https://4027610-sb1.app.netsuite.com", name: "Consitek Sandbox" },
        ];
      },
    },
  );
  const event = { senderFrame: { url: "http://localhost:5173/" }, sender: { getURL: () => "http://localhost:5173/", isDestroyed: () => false, send: () => {} } };
  const tabs = handlers.get("orvane:netsuite-tabs")!;
  const list = await tabs(event);
  assert.deepEqual(list.map((e: any) => e.name), ["Consitek", "Consitek Sandbox", undefined]);
  await tabs(event);
  // Both ready environments were looked up once; the sandbox was named by the first answer
  // but still had its own lookup started in the same call. The second call uses the cache.
  assert.ok(lookups.length <= 2);
});
