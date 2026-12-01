# Agent Sessions performance investigation

On December 1, 2026, opening a 90.3 MiB chat in the owner's live Orvane workspace took **780 ms**. Rechecking the same chat took **15 ms**. Git history also took longer during large chat reads. File Explorer continued serving directory listings in 17–20 ms. No agent turn was active during these measurements, so the cause of the reported workspace-wide freeze during streaming remains open.

## Live measurements

The probes used the running desktop app's local HTTP services and existing session history. Times include receiving the response. They do not measure painting the chat, keyboard latency, or missed canvas frames. Concurrent Git and File Explorer requests were issued alongside each of three transcript reads.

| Operation | Observed time | Workload |
| --- | ---: | --- |
| Open the median-sized transcript | 51 ms | 3.3 MiB, 38 messages returned |
| Open the largest transcript | 780 ms | 90.3 MiB, latest 60 messages returned |
| Recheck that transcript with its revision | 15 ms | Server reported it unchanged |
| Open three other large transcripts | 324, 447, 651 ms | 51.1, 50.3, 70.4 MiB respectively |
| Load Git history | 368–400 ms | Three reads of 150 commits, alongside status and a directory listing |
| Load Git history during a large transcript read | 411–465 ms | Same repository and page size |
| List the project folder during a large transcript read | 17–20 ms | 63 entries |
| Refresh the session list | 4–6 ms cached, 77–88 ms on slower refreshes | 276 sessions, about 101,000 response characters each time |
| Look up checkpoints or approvals | 4–7 ms | Three reads of each for one session |

During the 780 ms transcript read, the slowest of 27 lightweight server probes took 13 ms. The chat caller experienced a delay while other requests continued completing. The Git samples show concurrent slowdown, but three runs cannot establish its cause.

## Fixes already implemented

The changes are in the working tree on `codex/agent-session-stalls`, based on local `master` at `f3467d3`.

| Trigger | Change | Regression evidence |
| --- | --- | --- |
| A background poll updates one chat in a long sidebar | Reuse unchanged session objects and sidebar rows. Refresh affected rows when their metadata, status, account, lineage, or date grouping changes. | In a 600-session replay, one changed chat caused **599 unchanged timestamps** to be reformatted before the fix and **zero** afterward. |
| Opening a chat or completing a turn requests run history | Cache the checkpoint and approval fields from saved logs, invalidate entries when file metadata changes, and check files in batches of 16. | Three successive lookups parsed the same unchanged log **three times before** and **once after**. With 400 synthetic logs, the first lookup took 396 ms and repeat lookups took 43–48 ms. |

Both regressions failed on the old code and passed after the changes. The synthetic 400-log timings and the live 4–7 ms history timings used different workloads. [Sidebar implementation](../src/components/AgentSessions.vue) · [Run history implementation](../server/agent-runner.ts) · [Sidebar regression](../tests/agent-stream-performance.spec.ts) · [Run history regression](../tests/agent-history-performance.test.ts)

## Remaining work, in priority order

1. **Capture a freeze during an active turn.** Record canvas frame gaps and renderer long tasks while one visible session streams and a second canvas app processes a repeatable workload. Timestamp streamed updates, transcript polls, and the second app's request completions on the same timeline. Compare the longest pauses with the same workspace idle. This would distinguish a late server response from a renderer that received data promptly but displayed it late.
2. **Reduce the first-read cost for long chats.** On a cache miss the reader scans from byte zero before returning the latest page. The 90.3 MiB file yielded about 145 KiB of response text. Prototype a local index of complete record offsets and enough parser state to resume safely. Compare its latest page, older pages, tool results and context against a full parse. Cover an appended partial record and a replaced or truncated file, and time the first open after restarting Orvane. [Transcript reader](../server/session-transcripts.ts)
3. **Avoid sending an unchanged session list.** The sidebar fix reduces rendering work, but each poll still receives the full list. Return a revision for the session catalogue and send an unchanged response when it matches. Keep live run indicators fresh independently. Measure response size and indexing time separately, since a smaller response alone will not eliminate the directory scan. [Session list API](../server/agent-sessions-api.ts)
4. **Profile Git history before changing it.** The history endpoint launches several Git commands for references, mainline ancestry and the log. Time the commands individually on the same repository, both alone and while a large transcript opens. Use that breakdown to decide whether parallelizing independent reads or reusing reference metadata is worthwhile. Verify branch, commit and ref updates remain visible. [Git history service](../server/git.ts)

## Verification limits

Type-checking and focused tests passed for streaming in one and two views, checkpoint restore, the approval timeline, canvas panning and zoom, Browser shortcuts, and opening File Explorer through Ctrl+K. The full Playwright run stopped after 21 passes when the queued-follow-up test timed out waiting for a “Thinking” label before it could exercise the queue. The isolated rerun failed at the same assertion. Two NetSuite processing tests also reported Electron module-resolution errors, and the CSS guard flagged existing scrollbar rules in `FlowTestsView.vue`.

The live check used read operations and synthetic timing probes. It made no edits to the owner's workspace content. The proposed changes above have not been implemented or benchmarked.
