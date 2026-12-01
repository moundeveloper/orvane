// Session catalogue poll cost on the real Claude + Codex folders.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTranscripts } from "../server/session-transcripts.ts";
const d = () => mkdtempSync(join(tmpdir(), "orvane-list-"));
const claude = new SessionTranscripts(d()), codex = new SessionTranscripts(d(), join(homedir(), ".codex", "sessions"), "v.sqlite", "codex");
const lists = async () => (await Promise.all([claude.list(), codex.list()])).flat().sort((a, b) => b.updatedAt - a.updatedAt);
let t = performance.now(); let s = await lists(); console.log(`cold index ${s.length} sessions ${(performance.now() - t).toFixed(0)} ms`);
claude.invalidate(); codex.invalidate();
t = performance.now(); s = await lists(); const idx = performance.now() - t;
t = performance.now(); const json = JSON.stringify({ sessions: s, runs: [] }); const rev = createHash("sha1").update(JSON.stringify(s)).digest("base64url"); const ser = performance.now() - t;
const unchanged = JSON.stringify({ unchanged: true, revision: rev, runs: [] });
console.log(`warm re-index ${idx.toFixed(0)} ms | full response ${(json.length / 1024).toFixed(0)} KiB | serialize+hash ${ser.toFixed(1)} ms | unchanged response ${unchanged.length} B`);
