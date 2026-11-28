import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRunner } from "../server/agent-runner.ts";

// Chat turns run until they finish or the owner stops them: no hidden cap.
test("Claude and Codex chat turns start without a time limit", async () => {
  const root = await mkdtemp(join(tmpdir(), "orvane-no-time-limit-"));
  // A CLI that never answers keeps the run busy for the whole test.
  const runner = new AgentRunner(join(root, "runs"), () => {}, () => ({
    file: process.execPath,
    args: ["-e", "setTimeout(() => {}, 60000)"],
  }));
  const profile = { id: "default", name: "Default", env: { ...process.env } } as never;
  try {
    const codex = await runner.start({ provider: "codex", folder: root }, "Work");
    const claude = await runner.start({ provider: "claude", profile, folder: root }, "Work");
    const runs = (runner as unknown as { runs: Map<string, { timer?: unknown }> }).runs;
    assert.equal(runs.get(codex.id)?.timer, undefined);
    assert.equal(runs.get(claude.id)?.timer, undefined);
  } finally {
    runner.close();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
