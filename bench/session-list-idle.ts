import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";
const dir = mkdtempSync(join(tmpdir(), "orvane-idle-"));
const set = [new SessionTranscripts(dir), new SessionTranscripts(dir, join(homedir(), ".codex", "sessions"), undefined, "codex")];
let scans = 0, ms = 0;
for (const s of set) { const i = (s as any).index.bind(s); (s as any).index = async () => { scans++; const t = performance.now(); await i(); ms += performance.now() - t; }; }
await Promise.all(set.map((s) => s.list()));
scans = 0; ms = 0;
const t0 = performance.now(); let listMs = 0;
for (let i = 0; i < 15; i++) { await new Promise((r) => setTimeout(r, 1000)); const t = performance.now(); await Promise.all(set.map((s) => s.list())); listMs += performance.now() - t; }
console.log(`15 s idle: ${scans} full scans (${ms.toFixed(0)} ms), list calls total ${listMs.toFixed(0)} ms`);
set.forEach((s) => s.close());
