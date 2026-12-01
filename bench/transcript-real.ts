// Times the first and repeat open of the largest real Claude transcripts.
// Read-only on the transcript folder; the visuals database goes to a temp dir.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";

const dir = mkdtempSync(join(tmpdir(), "orvane-transcript-bench-"));
const t = new SessionTranscripts(dir);
const t0 = performance.now();
const all = await t.list();
console.log(`index ${all.length} sessions: ${(performance.now() - t0).toFixed(0)} ms`);
const big = [...all].sort((a, b) => b.bytes - a.bytes).slice(0, Number(process.env.TOP || 5));
for (const s of big) {
  const a = performance.now();
  const first = await t.readLatest(s.key, "");
  const b = performance.now();
  const again = await t.readLatest(s.key, (first as any).revision);
  const c = performance.now();
  const older = (first as any).before ? await t.read({ key: s.key, before: (first as any).before }) : null;
  console.log(
    `${(s.bytes / 1048576).toFixed(1)} MiB  first ${(b - a).toFixed(0)} ms  recheck ${(c - b).toFixed(0)} ms  ` +
    `msgs ${(first as any).messages.length} resp ${(JSON.stringify(first).length / 1024).toFixed(0)} KiB  older ${older?.messages.length ?? 0}`,
  );
}
