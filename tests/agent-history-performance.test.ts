import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRunner } from "../server/agent-runner.ts";

test("checkpoint and approval lookups parse unchanged run logs only once", async () => {
  const root = await mkdtemp(join(tmpdir(), "orvane-history-"));
  const directory = join(root, "agent-runs");
  const runner = new AgentRunner(root, () => {});
  const record = {
    id: "history-fixture", sessionId: "session", folder: root, message: "first",
    checkpoint: { commit: "a".repeat(40), at: "2026-01-10" },
    decisions: [{ tool: "Read", allowed: true, at: "2026-01-10" }],
    text: "x".repeat(60000),
  };
  const path = join(directory, "fixture.json");
  const parse = JSON.parse;
  let parses = 0;
  try {
    await mkdir(directory);
    await writeFile(path, JSON.stringify(record));
    JSON.parse = (text, reviver) => {
      if (text.startsWith('{"id":"history-fixture"')) parses++;
      return parse(text, reviver);
    };
    assert.equal((await runner.sessionCheckpoints("session")).length, 1);
    assert.equal((await runner.approvals("session")).length, 1);
    assert.equal((await runner.sessionCheckpoints("other")).length, 0);
    assert.equal(parses, 1);
    await writeFile(path, JSON.stringify({ ...record, message: "new message" }));
    assert.equal((await runner.sessionCheckpoints("session"))[0]?.message, "new message");
    await rm(path);
    assert.equal((await runner.approvals("session")).length, 0);
  } finally {
    JSON.parse = parse;
    runner.close();
    await rm(root, { recursive: true, force: true });
  }
});
