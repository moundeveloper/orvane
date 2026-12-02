// Summarizes a trace saved by electron/perf-trace.mjs: where the window's main
// thread went, the biggest style and layout passes, and which changes caused
// them (invalidation tracking).
//
//   node bench/read-perf-trace.mjs [.orvane/perf-traces/trace-….json]   (default: newest)
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

let file = process.argv[2];
if (!file) {
  const folder = join(process.env.ORVANE_DATA_DIR || ".orvane", "perf-traces");
  const newest = readdirSync(folder).filter((n) => /^trace-.*\d+Z\.json$/.test(n)).sort().at(-1);
  if (!newest) throw new Error(`No trace in ${folder}`);
  file = join(folder, newest);
}
let meta = {};
try { meta = JSON.parse(readFileSync(`${file.slice(0, -5)}.meta.json`, "utf8")); } catch {}
const raw = JSON.parse(readFileSync(file, "utf8"));
const all = Array.isArray(raw) ? raw : raw.traceEvents;
const pid = meta.rendererPid ?? all.find((e) => e.name === "TracingStartedInBrowser")?.args?.data?.frames?.[0]?.processId;
const events = all.filter((e) => e.pid === pid);
const mainTid = events.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain")?.tid;
const main = events.filter((e) => e.tid === mainTid);
console.log(file, "| renderer", pid, "| reason:", meta.reason ?? "?", "| events", main.length);

const ms = (us) => (us / 1000).toFixed(1);
const where = (d) => d?.nodeName || d?.nodeId || "?";
const stack = (d) => { const f = d?.stackTrace?.[0]; return f ? `${f.functionName || "?"} ${String(f.url || "").replace(/^.*\/assets\//, "")}:${f.lineNumber}:${f.columnNumber}` : ""; };
const tally = (rows, top = 12) => {
  const map = new Map();
  for (const key of rows) map.set(key, (map.get(key) || 0) + 1);
  return [...map].sort((a, b) => b[1] - a[1]).slice(0, top);
};

// Main-thread time by event (nested events overlap).
const totals = new Map();
for (const e of main) if (e.ph === "X" && e.dur) totals.set(e.name, (totals.get(e.name) || 0) + e.dur);
console.log("\nMain thread, top events (ms):");
for (const [name, dur] of [...totals].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`  ${ms(dur).padStart(8)}  ${name}`);

// Biggest style recalcs and layouts.
const styles = main.filter((e) => e.name === "UpdateLayoutTree" && e.dur).sort((a, b) => b.dur - a.dur);
const layouts = main.filter((e) => e.name === "Layout" && e.dur).sort((a, b) => b.dur - a.dur);
console.log(`\nStyle recalcs: ${styles.length}, ${ms(styles.reduce((s, e) => s + e.dur, 0))} ms. Biggest:`);
for (const e of styles.slice(0, 8)) console.log(`  ${ms(e.dur).padStart(7)} ms  elements ${e.args?.elementCount ?? "?"}`);
console.log(`Layouts: ${layouts.length}, ${ms(layouts.reduce((s, e) => s + e.dur, 0))} ms. Biggest:`);
for (const e of layouts.slice(0, 8)) {
  const b = e.args?.beginData || {};
  console.log(`  ${ms(e.dur).padStart(7)} ms  dirty ${b.dirtyObjects ?? "?"} of ${b.totalObjects ?? "?"} objects${b.partialLayout ? " (partial)" : ""}`);
}

// What invalidated style and layout, over the whole trace.
const byName = (name) => main.filter((e) => e.name === name).map((e) => e.args?.data || {});
const scheduled = byName("ScheduleStyleInvalidationTracking");
const recalc = byName("StyleRecalcInvalidationTracking");
const invalidator = byName("StyleInvalidatorInvalidationTracking");
const layoutInv = byName("LayoutInvalidationTracking");
const change = (d) => d.changedClass ? `class .${d.changedClass}` : d.changedAttribute ? `attr [${d.changedAttribute}]` : d.changedId ? `id #${d.changedId}` : d.changedPseudo ? `pseudo :${d.changedPseudo}` : d.reason || "?";
console.log(`\nScheduled style invalidations (${scheduled.length}): change on element`);
for (const [k, n] of tally(scheduled.map((d) => `${change(d)} on ${where(d)}  ${stack(d)}`))) console.log(`  ${String(n).padStart(5)}  ${k}`);
console.log(`Style recalc reasons (${recalc.length}):`);
for (const [k, n] of tally(recalc.map((d) => `${d.reason || "?"} on ${where(d)}  ${stack(d)}`))) console.log(`  ${String(n).padStart(5)}  ${k}`);
console.log(`Style invalidator (${invalidator.length}), selectors that matched a change:`);
for (const [k, n] of tally(invalidator.map((d) => `${d.reason || "?"} on ${where(d)} ${(d.invalidationList || []).map((i) => (i.classes || []).concat(i.attributes || [], i.tagNames || [], i.ids || []).join(",")).join(" | ").slice(0, 120)}`))) console.log(`  ${String(n).padStart(5)}  ${k}`);
console.log(`Layout invalidations (${layoutInv.length}):`);
for (const [k, n] of tally(layoutInv.map((d) => `${d.reason || "?"} on ${where(d)}  ${stack(d)}`))) console.log(`  ${String(n).padStart(5)}  ${k}`);

// The changes just before the single biggest style recalc.
const worst = styles[0];
if (worst) {
  const before = main.filter((e) => /InvalidationTracking$/.test(e.name) && e.ts <= worst.ts && e.ts > worst.ts - 300_000);
  console.log(`\nBefore the biggest style recalc (${ms(worst.dur)} ms, ${worst.args?.elementCount} elements), last 300 ms of invalidations (${before.length}):`);
  for (const [k, n] of tally(before.map((e) => `${e.name.replace("InvalidationTracking", "")}: ${change(e.args?.data || {})} on ${where(e.args?.data)}  ${stack(e.args?.data)}`), 15)) console.log(`  ${String(n).padStart(5)}  ${k}`);
}
