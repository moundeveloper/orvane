# Orvane UI slowdown during agent sessions: analysis so far

December 1, 2026. Status: cause narrowed to the Agent sessions chat; no fix applied yet. Continue from "Next steps".

## Symptom

While a session runs in the Agent sessions app, the whole Orvane window becomes sluggish. It gets worse as the turn gets longer.

## What the live recorder measured (owner's real window)

`src/perfRecorder.ts` logs every frame of 150 ms or more to `.orvane/perf-log.jsonl`, using Chromium's Long Animation Frames API (script, function, source position, forced layout time) plus a MutationObserver summary of what changed before each frame.

| Window | Slow frames | Blocked per minute |
| --- | ---: | ---: |
| 15:55–16:04, agent streaming | 110–178 per minute | **30–39 s of every 60 s** |
| 16:08–16:13, agent mostly idle | 3–51 per minute | 0.5–9 s |

- 310 s of the blocked time (1,847 frames) came from one handler: `DOMWebSocket.onmessage` in `src/sharedEvents.ts`, which hands each live run update to the Agent sessions app (`present()` in `src/components/AgentSessions.vue`).
- In those frames the script time is almost all **forced style and layout** (for example 288 ms of a 288 ms script). `present()` ends with `chat.value.scrollTop = chat.value.scrollHeight` after `nextTick`, which forces it synchronously.
- Updates arrive about 5 per second while the agent writes.
- The mutation summary (16:38–16:40, 14,788 elements on the page) shows each slow update changed only **2–5 elements**: the trail's elapsed time, an agent tile, sometimes the canvas camera's `transform`. So the chat is not being rebuilt. A small change is followed by a very expensive style and layout pass.

## Ruled out, with measurements

| Hypothesis | Result |
| --- | --- |
| Machine overloaded by the agent's work (Playwright, builds) | No. Total CPU 5–30% of 12 cores while it lagged (`bench/monitor-live.ps1`). |
| Orvane server slow | No. 2–34 ms per request throughout; the live run view is 41 KB. |
| Run updates too big or too frequent | No. 7 distinct states per minute in a captured run, 41 KB each. |
| Chat animations (DNA helix, shimmer, spinner) | Not the main cost in a short chat; pausing them changed little. |
| File Explorer folder-watch events | No. Their handlers only start a timer. |
| Forced layout is expensive on this canvas in general | No. In a copy of the owner's workspace, a content change followed by reading `scrollHeight` costs 0.6 ms; a camera move followed by the same read costs 0.3–1.6 ms. |
| `ThinkingTrail` rebuilds its whole list | No. It shows the last 6 entries with stable keys. |

## Leading hypothesis: the conversation is a CSS grid

`.cs-thread` (the container of every message) is `display: grid` with `grid-template-columns: minmax(0, 1fr)` and `gap: 16px` (AgentSessions.vue, CSS near line 4389). When any grid item changes size, the browser recomputes every row, so it lays out **every message of the history** again. A short chat stays cheap; a long one costs hundreds of ms per update. This matches:

- the cost growing with the length of the session;
- small DOM changes causing a huge forced layout;
- replays: a short turn (38 steps) cost the window 2.6 CPU-s per 15 s, a long turn (232 steps) 9.2 s, with frames up to 727 ms;
- a long real conversation (60 messages, ~148 KB) cost the window 8.0 CPU-s per 15 s plus 3.2 s on the GPU. Script was 0.08 s and the layout counters were small, so part of this may be painting; still to be split out.

The grid was chosen so that an unbreakable line cannot widen the list. The test "a long continued-session reference doesn't make the conversation scroll sideways" (tests/agent-sessions.spec.ts) guards that and must keep passing.

## Next steps

1. **Prove the grid hypothesis** with `bench/live-agent-run.ts` and the long conversation (READ = a long session's `/agents/read`): measure as is, then with `.cs-thread` as a block flow (`display: block` plus `> * + * { margin-top: 16px }`). Compare window CPU, long frames and forced layout.
2. **Split painting from layout** in the long-chat replay: run the same sample with animations paused (the bench has the step; it was interrupted).
3. If confirmed, change `.cs-thread` to a block flow with the same spacing and width rule, and check the sideways-scroll test.
4. Remove the synchronous `scrollHeight` read from `present()`: pin to the bottom once per animation frame instead, so updates don't force layout mid-task.
5. If long chats are still heavy, consider `content-visibility: auto` on older messages so off-screen history skips layout and paint. Check that scroll pinning and find-in-page still behave.
6. Verify in the owner's live window with the recorder (`.orvane/perf-log.jsonl`) during a long session.

## Replay harness notes

- `bench/live-agent-run.ts` launches Orvane on a backup copy of the workspace (`DATA`). It answers the shared event socket with `context.routeWebSocket`, replays captured run states (`RUN`, from `/agents/inspect-run`) and then streams growing text every 80 ms. It returns a recorded transcript (`READ`) and session list (`SESSIONS`).
- An `addInitScript` WebSocket stand-in does **not** work in the Electron production build; use `routeWebSocket`.
- Playwright's WebSocket routing adds its own overhead in the window, so Chromium traces taken during the replay overstate the cost. Compare A/B runs rather than absolute numbers.
- Vue component internals are not reachable in the production build.

## Uncommitted work in the checkout (as of this note)

The checkout is on `feat/netsuite-bundles`: another agent switched branches in this shared folder. Its files (NetSuite bundles components, `FlowTestsView.vue`, `README.md`, `server/archive.ts`, `server/files.ts`, `electron/netsuite.mjs`, `server/netsuite-metadata-operations.ts`, `NetSuiteHome.vue`, `NetSuiteView.vue`, `taste-log.md`, and the netsuite and flow-tests specs) belong to that work, not to this analysis.

This analysis's uncommitted changes, all tested unless noted:

| File | Change |
| --- | --- |
| `electron/main.mjs` | An unseen page's pause also covers cross-site iframes and workers (debugger auto-attach) and freezes CSS animations. Test: `tests/browser-pause.spec.ts`. |
| `src/components/LiveClip.vue` | A clip that reports its area while off screen re-checks and pauses. Verified on the owner's workspace; no automated test. |
| `src/components/terminal/TerminalPane.vue`, `tests/terminal-output.spec.ts` | The bar cursor blinks from a 500 ms timer instead of a per-frame CSS animation. |
| `src/perfRecorder.ts`, `server/perf-log-api.ts`, `src/main.ts`, `vite.config.ts` | Slow-frame recorder writing to `.orvane/perf-log.jsonl`. A diagnostic: decide whether it stays. |
| `bench/live-idle.ts`, `bench/live-agent-run.ts`, `bench/monitor-live.ps1` | Measurement tools used above. |

Measured effect of the first three, owner's workspace, 150 s idle: total CPU across all Orvane processes about 39.6 → 24.4 s (−38%), one run each.

Open decision from earlier: Browser pages that contain any `<iframe>` are never unloaded (they count as "may hold unsaved work"), which keeps NetSuite, Pinterest and pcpartpicker in memory. Allowing pages with only cross-site iframes to unload is the owner's call.

## Update, December 2, 2026: the grid hypothesis is ruled out

### Measured

- **In-page A/B** (`MICRO=1 bench/live-agent-run.ts`): in the same page, grow the last message, then read `scrollHeight`, 40 times with `.cs-thread` as grid, then as block flow, twice each.

  | Chat | Thread elements | Grid median / max | Block median / max |
  | --- | ---: | --- | --- |
  | Long history (66 messages) | 3,126 | 1.1–1.7 / 4.4–5.4 ms | 1.0–1.3 / 1.9–2.4 ms |
  | Short (6 messages) | 507 | 1.7–2.2 / 3.6–3.8 ms | 1.5–2.2 / 2.4–4.0 ms |

  The grid costs at most about 1 ms more. The owner's window paid 150–290 ms per update, about 100× more. **The grid is not the cause.**
- **Owner's log re-read** (15:55–16:04, field `forcedLayoutMs`): 1,304 slow frames, 308 s. Of that, 289 s is `DOMWebSocket.onmessage` (the shared event socket), and **285 s of it is forced style and layout**. Script work itself is close to zero. Long Animation Frames names only the entry point, so the line inside the handler that forces it is still unknown: it may be `present()`'s `scrollHeight` read or any other synchronous reader during Vue's flush.

### Corrections to the December 1 notes

- The "long real conversation" replay (8.0 CPU-s, small layout counters) did not show a live run. The captured run (`live-frames-long.json`) belongs to the "bundles view mock" chat, not to "Water simulation…", so the app never attached it. That number measured an idle long chat.
- The bench started a new 80 ms streaming timer on every reopen of the run stream and never stopped the old ones, so long runs ran out of memory. Fixed: one timer at a time.
- The bench sometimes opens the run stream twice at startup. The live run then does not render (`trail: 0`, `layouts 0`), so CPU numbers from such runs are invalid. Check the `trail:` line before comparing.

### Bench changes

- `THREAD_CSS`: CSS injected after the chat opens. `SHOT`: screenshot path. `TRACE`: enable the 5 s trace (off by default; it held a lot of memory). `MICRO`: the in-page A/B above.
- Run frames are retagged to `READ`'s session. For a long history with a live run, use the run's own chat with the long chat's messages in front (`combo-read.json` = `long-read` messages + `live-read`).

### Where this leaves us

The copy of the workspace never reproduces the cost (0.6 ms yesterday, 1–2 ms today). Something present only in the running window makes each small update invalidate a lot of style or layout: live Browser guests, long uptime, a `:has()` rule on `html` (AgentLauncher.vue has about 60 `html:has(.workspace.wallpaper-dark …)` rules), or state such as the canvas camera changing during the run. Next step: capture a Chromium trace **with invalidation tracking** from the owner's real window while an agent streams. Electron's `contentTracing` can record that from the main process without a debugging port, but it needs a change in `electron/main.mjs` and a full restart.

### Trace capture added (December 2)

- `electron/perf-trace.mjs` records a Chromium trace of the window through its own DevTools protocol (`webContents.debugger`, JSON events; Electron's `contentTracing` writes Perfetto protobuf instead). Categories include `disabled-by-default-devtools.timeline.invalidationTracking`, so every style recalc and layout lists the change that caused it and the JS line behind it.
- `src/perfRecorder.ts` asks for one 6 s trace when 3 slow frames land within 10 s. Never in the first minute after load, at most once per 15 minutes, 4 per launch. Skipped while DevTools is attached to the window.
- Automatic traces run only for the owner's workspace (no `ORVANE_DATA_DIR`), or with `ORVANE_PERF_TRACE=1`; `ORVANE_PERF_TRACE=0` turns them off. Saved to `.orvane/perf-traces/`, newest 3 kept, with a `.meta.json` (renderer pid, reason).
- Read with `node bench/read-perf-trace.mjs` (newest trace by default): main-thread time, biggest style and layout passes with element and object counts, and the invalidations, overall and in the 300 ms before the worst recalc.
- Test: `tests/perf-trace.spec.ts`.
