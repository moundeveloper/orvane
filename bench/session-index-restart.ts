// Session catalogue scan: first start vs restart with the saved index,
// on the real Claude + Codex folders (read-only; databases in a temp dir).
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";
const dir = mkdtempSync(join(tmpdir(), "orvane-index-"));
const open = () => [new SessionTranscripts(dir), new SessionTranscripts(dir, join(homedir(), ".codex", "sessions"), undefined, "codex")];
const scan = async (label: string) => {
  const set = open(), t = performance.now();
  const lists = await Promise.all(set.map((s) => s.list()));
  console.log(`${label.padEnd(18)} ${(performance.now() - t).toFixed(0).padStart(4)} ms  ${lists.flat().length} sessions`);
  const json = JSON.stringify(lists.flat().sort((a, b) => a.key.localeCompare(b.key)));
  set.forEach((s) => s.close());
  return json;
};
const a = await scan("first start");
const b = await scan("restart");
const c = await scan("restart again");
console.log("same list:", a === b && b === c);
