import { test, expect } from "./fixtures";

// Starting a shell blocks inside node-pty (ConPTY on Windows): ~80 ms for
// three warm starts here, more on a cold start or a busy machine.
// Shells start in a helper process, so the server keeps answering meanwhile.
test("starting terminals leaves the server answering other requests", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  // The dev server compiles the app's lazy parts on its own thread for a
  // while after load; that pause is not what this test is about.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(3000);
  const result = await page.evaluate(async () => {
    const ws = new WebSocket(`ws://${location.host}/__orvane/terminal`);
    await new Promise((done, fail) => { ws.onopen = done; ws.onerror = fail; });
    const ids = Array.from({ length: 3 }, (_, i) => `host-test-${Date.now()}-${i}`);
    const started = new Set<string>(), output = new Map<string, string>();
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.t === "started") started.add(message.id);
      if (message.t === "o") output.set(message.id, (output.get(message.id) || "") + message.d);
    };
    // Plain requests sent every 20 ms while the shells start.
    const delays: number[] = [];
    let probing = true;
    const probe = (async () => {
      while (probing) {
        const t = performance.now();
        const other = performance.now();
        await Promise.all([
          fetch("/__orvane/files/roots", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.text()).then(() => delays.push(performance.now() - t)),
          fetch("/__orvane/agents/default-modes", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.text()).then(() => (window as any).__light = [...((window as any).__light || []), Math.round(performance.now() - other)]),
        ]);
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    for (const id of ids) ws.send(JSON.stringify({ t: "open", id, cols: 80, rows: 24 }));
    const deadline = Date.now() + 30_000;
    while (started.size < ids.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    // The shells work: one echoes a marker back.
    ws.send(JSON.stringify({ t: "in", id: ids[0], d: "echo orvane-host-ok\r" }));
    while (!(output.get(ids[0]!) || "").includes("orvane-host-ok") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    probing = false;
    await probe;
    for (const id of ids) ws.send(JSON.stringify({ t: "kill", id }));
    ws.close();
    return { started: started.size, echoed: (output.get(ids[0]!) || "").includes("orvane-host-ok"), worst: Math.max(...delays), samples: delays.length, delays: delays.map(Math.round), light: (window as any).__light };
  });
  console.log("delays", JSON.stringify(result.delays), "light", JSON.stringify(result.light));
  expect(result.started).toBe(3);
  expect(result.echoed).toBe(true);
  expect(result.samples).toBeGreaterThan(3);
  // The first request opens its connection; after it, plain requests take a
  // few ms. Starting the shells in the server paused them ~80 ms.
  expect(Math.max(...result.delays.slice(1))).toBeLessThan(50);
});
