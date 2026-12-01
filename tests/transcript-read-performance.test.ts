import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";

const line = (uuid: string, type: "user" | "assistant", text: string) =>
  JSON.stringify({ type, uuid, timestamp: "2026-12-01T10:00:00.000Z", message: { content: [{ type: "text", text }] } }) + "\n";

test("long transcript records are joined once, not recopied on every chunk", async () => {
  const root = await mkdtemp(join(tmpdir(), "orvane-transcript-read-"));
  const projects = join(root, "projects"), folder = join(projects, "C--fixture");
  const reader = new SessionTranscripts(join(root, "data"), projects);
  const concat = Buffer.concat;
  let copied = 0;
  try {
    await mkdir(folder, { recursive: true });
    // 40 records of ~900 KB, each split across many read chunks.
    let body = "", bytes = 0;
    for (let i = 0; i < 40; i++) body += line(`big-${i}`, i % 2 ? "assistant" : "user", `${i}:` + "x".repeat(900_000));
    body += line("small", "user", "hello");
    body += line("oversized", "assistant", "y".repeat(1_100_000));
    bytes = Buffer.byteLength(body);
    const path = join(folder, "fixture.jsonl");
    await writeFile(path, body);
    // Trailing record without its newline is not committed yet.
    await appendFile(path, line("partial", "assistant", "done").slice(0, -10));
    Buffer.concat = ((list: readonly Uint8Array[], length?: number) => {
      const out = concat(list, length);
      copied += out.length;
      return out;
    }) as typeof Buffer.concat;
    const [session] = await reader.list();
    const first = await reader.read({ key: session!.key, limit: 100 });
    Buffer.concat = concat;

    assert.deepEqual(first.messages.map((m) => m.id), [...Array.from({ length: 40 }, (_, i) => `big-${i}`), "small"]);
    assert.equal(first.messages[3]!.text.length, 30000);
    assert.ok(first.messages[3]!.truncated);
    assert.ok(first.warnings.some((w) => w.startsWith("Oversized transcript records")));
    // Old reader copied each long record once per chunk: ~8x the file size.
    assert.ok(copied < bytes * 1.5, `copied ${copied} bytes for a ${bytes}-byte file`);

    await appendFile(path, line("partial", "assistant", "done").slice(-10));
    const next = await reader.read({ key: session!.key, limit: 100 });
    assert.equal(next.messages.at(-1)!.id, "partial");
    assert.equal(next.messages.at(-1)!.text, "done");
  } finally {
    Buffer.concat = concat;
    reader.close();
    await rm(root, { recursive: true, force: true });
  }
});
