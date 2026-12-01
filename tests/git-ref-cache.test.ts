import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitService, stopRefWatches } from "../server/git.ts";

// Ref state is reused between history reads; every kind of ref change made
// outside Orvane must still show on the next read.
test("cached Git refs follow branch, commit, checkout and tag changes", async () => {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "orvane-git-refs-")));
  const repo = join(root, "repo");
  // No background gc or maintenance: a detached Git would hold the runner open.
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.fsmonitor=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  await writeFile(join(repo, "a.txt"), "1");
  run("add", ".");
  run("commit", "-q", "-m", "first");
  const service = new GitService(join(root, "data"));
  const { id } = (await service.invoke("git_workspace_add", { path: repo })) as { id: string };
  const history = async () =>
    (await service.invoke("git_history", { workspaceId: id, limit: 50 })) as {
      head: string; branch: string; refs: { name: string }[]; commits: { subject: string }[];
    };
  const settle = () => new Promise((r) => setTimeout(r, 250));
  try {
    await history();
    await settle(); // the watchers are up
    const first = await history();
    assert.equal(first.branch, "main");
    assert.deepEqual(first.refs.map((r) => r.name), ["main"]);

    run("branch", "feature");
    await settle();
    assert.deepEqual((await history()).refs.map((r) => r.name).sort(), ["feature", "main"]);

    await writeFile(join(repo, "a.txt"), "2");
    run("commit", "-q", "-am", "second");
    await settle();
    const committed = await history();
    assert.equal(committed.head, run("rev-parse", "HEAD"));
    assert.equal(committed.commits[0]?.subject, "second");

    run("checkout", "-q", "feature");
    await settle();
    assert.equal((await history()).branch, "feature");

    run("tag", "v1");
    run("pack-refs", "--all");
    await settle();
    assert.deepEqual((await history()).refs.map((r) => r.name).sort(), ["feature", "main", "v1"]);
  } finally {
    stopRefWatches();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
});
