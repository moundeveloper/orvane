# Orvane UI cost during agent runs: live measurements

December 2, 2026. Measured in the owner's real running Orvane (19 apps, 10 Browser pages, about 13,300 elements), driven through a local DevTools port while agent turns streamed in the Agent sessions app. Follows [UI-PERFORMANCE-2026-12-01.md](UI-PERFORMANCE-2026-12-01.md).

## Result

While a turn runs, the "thinking" title shimmer (`.shimmer` in `ThinkingTrail.vue`, a `background-position` animation on text clipped with `background-clip: text`) is the main cost of the whole window.

Main-thread work per 8 s, during a run in a long chat (61 messages on screen):

| Variant | Work per 8 s |
| --- | ---: |
| As is | 4.7–6.5 s |
| DNA helix paused | 4.6 s |
| **Shimmer paused** | **1.8 s** |
| Helix and shimmer paused | 0.8 s |
| Other 18 apps hidden (`content-visibility: hidden`) | 3.4–4.6 s |
| Off-screen chat messages `content-visibility: auto` | no change |
| Shimmer given its own layer (`will-change`, `contain: paint`), or the whole trail | no change |
| Shimmer at 20 fps (`steps(36)`) | no change |
| **Shimmer moved by `transform` on an overlay (prototype)** | **0.4–2.1 s** |

Idle (no run): 0.07 s per 10 s; only 3 off-screen Browser tab loading rings animate.

## Why

The shimmer changes paint every frame, so every frame runs Chromium's full main-thread pipeline over the whole page: PrePaint, compositing inputs and Layerize (`PaintArtifactCompositor::Update`). In an 8 s trace: Layerize 2.4 s, PrePaint 1.3 s, compositing inputs 1.2 s, against about 6 s of main-thread tasks. Style and layout themselves are small (layout 10 ms in 8 s). Page size multiplies it, which is why hiding the other apps helps a little. Isolating the element in its own layer does not avoid the per-frame Layerize.

The DNA helix animates `transform` only and costs about 0.5–1 s per 8 s; most of that disappears once nothing else forces main-thread frames.

## Not reproduced today

Yesterday's log showed 150–290 ms forced layouts inside the run-event handler. Today, with the trace build, three runs in short and long chats produced no slow frames (≥150 ms) after startup. The steady 60–75% main-thread load above is what remains, and it leaves little headroom: any extra work on top of it (a large reply re-render, Browser pages loading) turns into visible freezes. Startup still shows 113–201 ms forced layouts in agent-session request handlers (`Response.json.then`, same code area).

## Proposed fix (needs the owner's look check)

Keep the same look, but move the shimmer to the compositor: the title in its solid colour, plus a copy of the text in the highlight colour inside a narrow window. The window slides with `transform` and the inner copy counter-slides so the letters stay aligned; the window has a static gradient mask for soft edges. Only `transform` animates, so no per-frame paint.

The quick prototype (gradient overlay with `mix-blend-mode: lighten`) cut the cost to 0.4–2.1 s but did not match the look: the band also showed over the background, because the blend does not reach the app background through the composited layers.

## Tools

- `scratchpad` scripts drove the live window through `--remote-debugging-port=9339` (127.0.0.1 only), injecting CSS A/B variants and reading `Performance.getMetrics`. Orvane was restarted normally afterwards.
- Traces from today are in `.orvane/perf-traces/` (`node bench/read-perf-trace.mjs <file>`).

## Fix applied (December 2)

`ThinkingTrail.vue`: the running step's title shimmer now moves only by `transform`. The title's own text is transparent (still there for find, selection and screen readers). Two CSS-content copies draw it: the light one in a window masked with the band's fade, the dark one in a wider window with the same fade as a hole. Each window slides with the band while its copy slides back, so the letters stay in place and light + dark add up to the old gradient. Each window also holds the second band that the old repeating gradient showed near the end of each cycle.

- **Look:** compared frame by frame with the old shimmer (8%, 20%, 30%, 70%, 75%, 95% of the cycle; one-line and wrapped titles): same band position, colours and letter weight. Reduced motion shows the plain title as before.
- **Cost, live, during a run in the long chat:** 0.24–0.57 s of main-thread work per 8 s, against 4.7–6.5 s before; all animations paused gives 0.18 s.
- **Test:** `tests/agent-browser-rendering.spec.ts` › "the running step's title shimmers by transform only" fails on the old code (it animated `background-position`) and passes now.
- Playwright's `getByText` counts CSS-generated text, so two lookups of the running "Thinking" step in `tests/agent-sessions.spec.ts` now use the heading's accessible name.
- Already failing before this change: `agent-browser-rendering` › "streaming a long agent run…" (times out at 30 s), and in `agent-sessions.spec.ts` the tests at lines 346, 395, 660 and 785 (Codex fixture runs).
- Not changed: `AgentRunActivity.vue` has a second shimmer built the old way. It wasn't measured on screen during runs.
