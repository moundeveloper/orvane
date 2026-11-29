import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { LocalDatabase } from "../server/database.ts";
import { OfflineWorkspace } from "../server/offline.ts";
import { emptyWorkspace } from "../src/model.ts";
import { recoverDraft } from "../src/recoverDraft.ts";

test("a real offline MCP edit and the browser draft both survive lease recovery", () => {
  const directory = mkdtempSync(join(tmpdir(), "orvane-lease-"));
  const path = join(directory, "workspace.sqlite");
  const db = new LocalDatabase(path);
  const raw = new Database(path);
  const offline = new OfflineWorkspace(directory);
  try {
    const base = emptyWorkspace();
    db.acquire("browser");
    db.write("browser", 0, base);
    const draft = structuredClone(base);
    draft.shortcuts.home = "z";
    const command = { commands: [{ operation: "group_create" as const, args: { id: "writing", name: "Writing" } }] };
    assert.throws(() => offline.request(command), /owns editing/);
    raw.prepare("UPDATE lease SET expires=0").run();
    offline.request(command, "sqlite:1");
    assert.throws(() => db.write("browser", 1, draft), /owns editing/);
    assert.equal(db.acquire("browser").revision, 2);
    assert.throws(() => db.write("browser", 1, draft), /not overwritten/);
    const remote = db.read().data!;
    const merged = recoverDraft(base, draft, remote);
    db.write("browser", 2, merged, "Before editing ownership recovery", remote, "test-receipt");
    const current = db.read();
    assert.equal(current.data?.shortcuts.home, "z");
    assert.deepEqual(current.data?.groups, remote.groups);
    assert.equal(remote.groups?.length, 1);
    assert.deepEqual(db.snapshot()?.data, remote);
    assert.deepEqual(db.appData("workspace-save-receipt"), { receipt: "test-receipt", revision: 3 });
  } finally {
    offline.close();
    raw.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
