// Records frames that block the window (Chromium's Long Animation Frames
// API) to .orvane/perf-log.jsonl through server/perf-log-api.ts, so a freeze
// can be traced to the script, function and file that caused it after the
// fact. Only frames of 150 ms or more are kept; nothing runs between them.

const THRESHOLD_MS = 150;
type Script = {
  invoker?: string;
  invokerType?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
  duration: number;
  forcedStyleAndLayoutDuration?: number;
  pauseDuration?: number;
};
type Frame = PerformanceEntry & {
  blockingDuration?: number;
  renderStart?: number;
  styleAndLayoutStart?: number;
  scripts?: Script[];
};

const short = (url = "") => url.replace(/^https?:\/\/[^/]+\//, "").replace(/\?.*$/, "");
let queue: unknown[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function flush() {
  timer = undefined;
  if (!queue.length) return;
  const body = JSON.stringify(queue.splice(0, 200));
  void fetch("/__orvane/perf-log", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}

// What the page changed since the last report, by where: a slow frame lists
// the parts of the UI that were rebuilt or restyled before it.
let changes = new Map<string, number>();
function placeOf(node: Node | null): string {
  let el = node instanceof Element ? node : node?.parentElement ?? null;
  const path: string[] = [];
  for (; el && path.length < 3; el = el.parentElement) {
    const cls = typeof el.className === "string" ? el.className.split(/\s+/).find((c) => c && !c.startsWith("is-")) : "";
    if (cls) path.unshift(`${el.tagName.toLowerCase()}.${cls}`);
  }
  return path.join(" > ") || "?";
}
function watchChanges() {
  new MutationObserver((records) => {
    for (const record of records) {
      const key = `${record.type === "attributes" ? `@${record.attributeName}` : record.type} ${placeOf(record.target)}`;
      const weight = record.type === "childList" ? record.addedNodes.length + record.removedNodes.length : 1;
      changes.set(key, (changes.get(key) ?? 0) + weight);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
}
function takeChanges() {
  const top = [...changes].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([where, n]) => `${n} ${where}`);
  const total = [...changes.values()].reduce((s, n) => s + n, 0);
  changes = new Map();
  return { total, top };
}

export function startPerfRecorder() {
  if (!PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) return;
  watchChanges();
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as Frame[]) {
      if (entry.duration < THRESHOLD_MS) {
        changes = new Map(); // fast frame: start counting afresh
        continue;
      }
      const end = entry.startTime + entry.duration;
      queue.push({
        at: new Date(performance.timeOrigin + entry.startTime).toISOString(),
        ms: Math.round(entry.duration),
        blocking: Math.round(entry.blockingDuration ?? 0),
        // Time after scripts: style + layout, then paint and the rest.
        styleLayoutMs: entry.styleAndLayoutStart ? Math.round(end - entry.styleAndLayoutStart) : 0,
        renderMs: entry.renderStart ? Math.round(end - entry.renderStart) : 0,
        hidden: document.hidden,
        elements: document.getElementsByTagName("*").length,
        changed: takeChanges(),
        scripts: (entry.scripts ?? [])
          .filter((script) => script.duration >= 5)
          .sort((a, b) => b.duration - a.duration)
          .slice(0, 8)
          .map((script) => ({
            ms: Math.round(script.duration),
            forcedLayoutMs: Math.round(script.forcedStyleAndLayoutDuration ?? 0),
            invoker: String(script.invoker ?? "").slice(0, 120),
            type: script.invokerType,
            fn: script.sourceFunctionName,
            src: `${short(script.sourceURL)}:${script.sourceCharPosition ?? ""}`,
          })),
      });
      timer ??= setTimeout(flush, 5000);
    }
  }).observe({ type: "long-animation-frame", buffered: true });
  addEventListener("pagehide", flush);
}
