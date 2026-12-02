// Replays a recorded live agent run into the Agent sessions app of a copy of
// the owner's workspace and measures what the running chat costs.
//
//   DATA=<workspace copy> RUN=<frames.json> READ=<read.json> SESSIONS=<sessions.json> \
//     node --import tsx bench/live-agent-run.ts
//
// frames.json: [{at, view}] captured from /agents/inspect-run while it ran.
// The run's updates arrive through a stand-in for the shared event socket;
// the session list and transcript come from the recorded responses.
import { _electron as electron } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const data = process.env.DATA!;
const frames = JSON.parse(readFileSync(process.env.RUN!, "utf8")) as { at: number; view: any }[];
const read = JSON.parse(readFileSync(process.env.READ!, "utf8"));
const sessions = JSON.parse(readFileSync(process.env.SESSIONS!, "utf8"));
// The run may come from another chat than READ: retag it to READ's session,
// otherwise the app never shows it as that chat's live run.
for (const f of frames) Object.assign(f.view, { sessionId: read.session.sessionId, profileId: read.session.profileId, folder: read.session.project });
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const app = await electron.launch({ args: ["electron/main.mjs"], env: { ...env, ORVANE_DATA_DIR: data, ORVANE_MCP_STATE_DIR: data, ORVANE_PORT: "5198", ORVANE_USER_DATA: join(data, "profile") } });
try {
  const page = await app.firstWindow();
  page.on("console", (m) => { if (m.text().includes("[asdbg]")) console.log("PAGE", m.text().slice(0, 200)); });
  const run = { ...frames.at(-1)!.view, status: "running" };
  // The shared event socket, answered here: run events replay the recorded
  // states and then stream growing text every 80 ms; other streams stay quiet.
  let streamed = 0;
  let runOpens = 0;
  // One streaming timer at a time: a reopened run stream replaces the old one,
  // otherwise timers pile up and the bench itself runs out of memory.
  let timer: ReturnType<typeof setInterval> | undefined;
  let timerId: unknown;
  await page.context().routeWebSocket(/\/__orvane\/events$/, (ws) => {
    ws.onMessage((raw) => {
      const { op, id, url } = JSON.parse(String(raw));
      if (op === "close" && id === timerId) { clearInterval(timer); timer = undefined; }
      if (op !== "open") return;
      ws.send(JSON.stringify({ id, kind: "open" }));
      if (!String(url).includes("run-events")) return;
      const send = (view: unknown) => ws.send(JSON.stringify({ id, kind: "event", event: "message", data: JSON.stringify(view), lastEventId: "" }));
      for (const f of frames) send({ ...f.view, status: "running" });
      const base = { ...frames[frames.length - 1].view, status: "running" };
      let text = String(base.text || "");
      runOpens++;
      clearInterval(timer);
      timerId = id;
      timer = setInterval(() => {
        text += ` word${streamed++} streamed text with some **bold** and \`code\``;
        if (streamed % 10 === 0) text += "\n\n- item one\n- item two\n\n";
        try { send({ ...base, text, textParts: [...(base.textParts || []).slice(0, -1), text] }); } catch { clearInterval(timer); }
      }, 80);
    });
  });
  await page.route("**/__orvane/agents/sessions", (route) => route.fulfill({ json: { ...sessions, runs: [] } }));
  const hits: string[] = [];
  await page.route("**/__orvane/agents/read", (route) => {
    const body = route.request().postDataJSON() || {};
    hits.push(`${body.key === read.session.key ? "ours" : "other"}${body.includeRun ? "+run" : ""}`);
    if (body.key !== read.session.key) return route.continue();
    return route.fulfill({ json: { ...read, revision: "replay", ...(body.includeRun ? { run } : {}) } });
  });
  await page.route("**/__orvane/agents/inspect-run", (route) => route.fulfill({ json: run }));
  await page.reload();
  await page.locator('main[data-ready="true"]').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(8000);
  // Go to the Agent sessions app from the dock and open the recorded chat.
  const dock = page.getByRole("navigation", { name: "Canvas apps" });
  await dock.getByRole("button", { name: /Agent sessions/ }).first().click();
  await page.waitForTimeout(1500);
  const app_ = page.locator(".agent-sessions-app").first();
  await app_.getByRole("button", { name: new RegExp(read.session.title.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().click();
  await page.waitForTimeout(5000);
  // A/B: THREAD_CSS=<css> is injected once the chat is open (e.g. to try a block flow).
  if (process.env.THREAD_CSS) { await page.addStyleTag({ content: process.env.THREAD_CSS }); await page.waitForTimeout(1000); console.log("injected:", process.env.THREAD_CSS); }
  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT }); console.log("shot:", process.env.SHOT, "| thread children:", await app_.locator(".cs-thread > *").count(), "| live els:", await app_.locator("[class*=live]").count()); }
  // MICRO=1: in this same page, time "grow the last message + forced layout" with
  // the thread as grid, then as block flow. Deterministic A/B, no replay timing.
  if (process.env.MICRO) {
    await page.evaluate("window.__name = (f) => f");
    const result = await page.evaluate(async () => {
      const thread = document.querySelector(".cs-thread") as HTMLElement;
      const chat = thread.closest(".cs-chat") as HTMLElement || thread.parentElement!;
      const last = thread.lastElementChild as HTMLElement;
      const style = document.createElement("style");
      document.head.append(style);
      const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      const time = async (css: string) => {
        style.textContent = css;
        await frame(); void chat.scrollHeight; await frame();
        const out: number[] = [];
        for (let i = 0; i < 40; i++) {
          const s = document.createElement("span");
          s.textContent = ` grow ${i} with some more words to wrap the line`;
          last.append(s);
          const t0 = performance.now();
          chat.scrollTop = chat.scrollHeight;
          out.push(performance.now() - t0);
          await frame();
        }
        out.sort((a, b) => a - b);
        return { median: +out[20].toFixed(2), p90: +out[36].toFixed(2), max: +out[39].toFixed(2) };
      };
      const grid1 = await time("");
      const block1 = await time(".cs-thread{display:block!important}.cs-thread>*+*{margin-top:16px}");
      const grid2 = await time("");
      const block2 = await time(".cs-thread{display:block!important}.cs-thread>*+*{margin-top:16px}");
      style.remove();
      return { elements: document.getElementsByTagName("*").length, threadChildren: thread.children.length, threadElements: thread.getElementsByTagName("*").length, grid1, block1, grid2, block2 };
    });
    console.log("MICRO", JSON.stringify(result));
    await app.close();
    process.exit(0);
  }

  const cpu = async () => Object.fromEntries((await app.evaluate(({ app, webContents }) => {
    const main = webContents.getAllWebContents().find((c) => c.getType() === "window")!.getOSProcessId();
    return app.getAppMetrics().filter((m) => m.pid === main || m.type === "GPU").map((m) => [m.pid === main ? "window" : "gpu", m.cpu.cumulativeCPUUsage ?? 0]);
  })) as [string, number][]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const counters = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]));
  const sample = async (label: string) => {
    const [c0, p0] = [await cpu(), await counters()];
    await page.waitForTimeout(15_000);
    const [c1, p1] = [await cpu(), await counters()];
    console.log(label.padEnd(30), `window ${(c1.window - c0.window).toFixed(2)}s  gpu ${(c1.gpu - c0.gpu).toFixed(2)}s  per 15 s`,
      `| task ${(p1.TaskDuration - p0.TaskDuration).toFixed(2)}s script ${(p1.ScriptDuration - p0.ScriptDuration).toFixed(2)}s style ${(p1.RecalcStyleDuration - p0.RecalcStyleDuration).toFixed(2)}s layout ${(p1.LayoutDuration - p0.LayoutDuration).toFixed(2)}s recalcs ${p1.RecalcStyleCount - p0.RecalcStyleCount} layouts ${p1.LayoutCount - p0.LayoutCount}`);
  };
  await page.evaluate("window.__name = (f) => f");
  console.log("running chat visible:", await app_.locator(".cs-live, .live").count(), "| animations:", JSON.stringify(await page.evaluate(() =>
    [...new Set(document.getAnimations().filter((a) => a.playState === "running").map((a) => {
      const el = (a.effect as KeyframeEffect)?.target as Element | null;
      return `${(a as CSSAnimation).animationName} on ${el?.tagName.toLowerCase()}.${el ? [...el.classList].slice(0, 2).join(".") : ""}`;
    }))])));
  await page.evaluate(() => {
    const w = window as any; w.__loaf = { frames: 0, ms: 0, forced: 0, worst: 0 };
    new PerformanceObserver((list) => { for (const e of list.getEntries() as any[]) { if (e.duration < 50) continue; w.__loaf.frames++; w.__loaf.ms += e.duration; w.__loaf.worst = Math.max(w.__loaf.worst, e.duration); for (const s of e.scripts || []) w.__loaf.forced += s.forcedStyleAndLayoutDuration || 0; } }).observe({ type: "long-animation-frame" });
  });
  console.log("read hits:", JSON.stringify(hits.slice(-8)), "apps:", await page.locator(".agent-sessions-app").count());
  console.log("hidden:", await page.evaluate(() => document.hidden), "trail:", await app_.locator(".cs-trail, .thinking-trail, [class*=trail]").count(), "elapsed:", await app_.locator(".cs-trail-time").first().textContent().catch(() => "none"));
  console.log("vue state:", await page.evaluate(() => { const el: any = document.querySelector(".agent-sessions-app"); let c = el?.__vueParentComponent; while (c && !c.setupState?.run) c = c.parent; const s = c?.setupState; return s ? JSON.stringify({ status: s.run?.status, id: s.run?.id, live: s.live, working: s.working, active: s.active }) : "no component"; }));
  console.log("run stream opens:", runOpens, "streamed updates so far:", streamed, "chat title:", await app_.locator(".cs-title, h2, header").first().textContent().catch(() => "?"));
  // A 5 s Chromium trace: where the window's main-thread time goes, by event.
  if (process.env.TRACE) {
    const events: any[] = [];
    cdp.on("Tracing.dataCollected", (e: any) => events.push(...e.value));
    const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
    await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink,v8.execute", transferMode: "ReportEvents" });
    await page.waitForTimeout(5000);
    await cdp.send("Tracing.end");
    await done;
    const main = events.find((e) => e.name === "TracingStartedInBrowser")?.args?.data?.frames?.[0]?.processId;
    const totals = new Map<string, number>();
    for (const e of events) if (e.ph === "X" && e.dur && (!main || e.pid === main)) totals.set(e.name, (totals.get(e.name) || 0) + e.dur / 1000);
    console.log("TRACE 5 s, main renderer, top events (ms, nested events overlap):");
    for (const [k, v] of [...totals].sort((a, b) => b[1] - a[1]).slice(0, 18)) console.log(`  ${v.toFixed(0).padStart(6)}  ${k}`);
  }
  await sample("text streaming");
  await page.addStyleTag({ content: "*, *::before, *::after { animation-play-state: paused !important; }" });
  await page.waitForTimeout(500);
  await sample("same, animations paused");
  console.log("running animations:", JSON.stringify(await page.evaluate(() => [...new Set(document.getAnimations().map((a) => (a as CSSAnimation).animationName + " " + (((a.effect as KeyframeEffect)?.target as Element)?.className || "")))])));
  console.log("long frames (>50 ms) in window:", JSON.stringify(await page.evaluate(() => (window as any).__loaf), (k, v) => (typeof v === "number" ? Math.round(v) : v)));
} finally { await app.close(); }
