import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";

// The first message names a session and stays its title; the project (cwd)
// is re-read whenever the file is, so it shows whether a file was read.
const record = (title: string, cwd: string) =>
  JSON.stringify({ type: "user", sessionId: "s", cwd, message: { content: title } }) + "\n";

test("a restart reuses the saved session index and re-reads only changed files", async () => {
  const root = await mkdtemp(join(tmpdir(), "orvane-transcript-index-"));
  const data = join(root, "data"), projects = join(root, "projects"), folder = join(projects, "project");
  const a = join(folder, "a.jsonl"), b = join(folder, "b.jsonl");
  // Each call is a fresh reader on the same data folder: a restart.
  const rows = async () => {
    const reader = new SessionTranscripts(data, projects);
    try {
      return (await reader.list()).map((s) => `${s.title} @ ${s.project}`).sort();
    } finally {
      reader.close();
    }
  };
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(a, record("First", "/one"));
    await writeFile(b, record("Other", "/one"));
    const fixed = new Date("2026-01-01T00:00:00Z");
    await utimes(a, fixed, fixed);
    assert.deepEqual(await rows(), ["First @ /one", "Other @ /one"]);

    // Same size and modification time: the saved entry is used, unread.
    await writeFile(a, record("First", "/two"));
    await utimes(a, fixed, fixed);
    assert.equal((await stat(a)).mtimeMs, fixed.getTime());
    assert.deepEqual(await rows(), ["First @ /one", "Other @ /one"]);

    // A newer modification time: the file is read again.
    await utimes(a, new Date(), new Date(Date.now() + 5000));
    assert.deepEqual(await rows(), ["First @ /two", "Other @ /one"]);

    // A deleted file leaves the list and the saved index.
    await rm(b);
    assert.deepEqual(await rows(), ["First @ /two"]);
    assert.deepEqual(await rows(), ["First @ /two"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an idle session list is not rescanned until a transcript changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "orvane-transcript-watch-"));
  const data = join(root, "data"), projects = join(root, "projects"), folder = join(projects, "project");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "a.jsonl"), record("First", "/one"));
  const reader = new SessionTranscripts(data, projects);
  const scans = { count: 0 };
  const index = (reader as any).index.bind(reader);
  (reader as any).index = () => (scans.count++, index());
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    assert.equal((await reader.list()).length, 1);
    assert.equal(scans.count, 1);
    // Five seconds later with nothing changed: no rescan.
    await new Promise((r) => setTimeout(r, 300));
    offset += 5000;
    await reader.list();
    assert.equal(scans.count, 1);
    // A new chat appears on the next list after the 3 s spacing.
    await writeFile(join(folder, "b.jsonl"), record("Second", "/one"));
    await new Promise((r) => setTimeout(r, 300));
    offset += 5000;
    assert.deepEqual((await reader.list()).map((s) => s.title).sort(), ["First", "Second"]);
    assert.equal(scans.count, 2);
    // Still rescanned once a minute even without a change.
    offset += 61_000;
    await reader.list();
    assert.equal(scans.count, 3);
  } finally {
    Date.now = realNow;
    reader.close();
    await rm(root, { recursive: true, force: true });
  }
});
