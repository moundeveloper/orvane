# Taste log: the owner's decisions

Quotes are the owner's own words (typos kept out). Newest last. Add to this file when the owner picks, rejects or corrects a design.

## Motion and animation study (video reference → demos → Orvane components)

- On a recreated animation: "I don't like the jump at the beginning of the animation, I want a smooth experience."
- "A little bit confused with the chat text, the input, the number field. It's a little bit too jarring. The text disappears and reappears. It's glitchy."
- "The animation for the number field ... doesn't match the vibe of Orvane. It looks like a cyberpunk thing, where Orvane is soft and sophisticated."
- Motion areas: wants motion in content changes, builder transitions, app creation/switching and popovers. Hates bouncing/overshoot, staggered entrances, content moving to make room, waiting before input, lingering exits. "What I hate is jittery animations that ruin the experience."
- Rejected the checkbox background flash.

## Radial wheel (3 redesigns → picks)

- Picked **Halo** from three; then three variations on it.
- "I like the Halo glow, but the background of the wheel should be frosted glass, just like the Orvane header, and the fading should also reach the edge" (it stopped 1-2px short). Wants smoother transitions between a group and the main ring.
- Rejected: outer items that "just scale back into the center", an inner-shadow hover on the centre. "Not what I asked: the transition from the outer circle into the inner one should be gradual and smooth."
- Rejected three further versions as "absolutely awful"; asked to go back to Halo and merge only the proximity fade from another variant. Picked **Glow Blend** (`examples/radial-glow-blend.html`).
- Then: the hovered icon reflected in the centre; animations for appear, select and the edit-config centre.
- Lesson: when the owner names exactly which two parts to merge, merge exactly those and change nothing else.

## AI composer ("AI prompt glass")

- Frosted and reflective glass studies over a working canvas backdrop. Approved glass: 8% cool-white tint, 8px blur at 120% saturation, faint white edge, soft shadow, content readable through it.
- "To the dropdown add search so I can find immediately the model I want."
- Context chips "should be streamlined into the text area" (inside the field, not a separate row).
- Shift+Enter must add a line and Escape leave the field, "like it does in the chat bots".
- Reference picked: a rounded composer with attachments and send inside the field.
- Use the Orvane AI mark, not sparkles.

## Agent sessions

- Working indicator: did not like the first options; pointed at a Pinterest pin: "I really like it, the DNA kind of animation." Then: "Make it more like the pin. This one looks too bulky." "The balls, when merged and about to split up, are a little bit too big." "Could we compress it on the width side? Make it more compact." → "Perfect."
- Rejected the "Then it writes the answer" line under the run steps: "like duh of course it will." No filler lines that state the obvious; the header (Thinking / Working / Replying) and the DNA loader say enough. Also: only one loader while a run works (no spinning AI mark beside the DNA loader), and Stop sits round inside the context ring where Send was, not as a wide text button.
- Step done mark: picked **Drawn tick** over check circle and checkbox. "I don't like the [row] with the line in the middle" (strikethrough).
- Step details: picked **Inline expand** over side inspector and input/output tabs. Wanted tool, what it did, inputs, outputs, and the drawn tick per step.
- On a mock with a new orb as the thinking mark: "put the already established AI loader there" (the DNA loader). Reuse what exists.
- Scrollbar "should not reach this low and occupy the space of the chat text" (keep scrollbars inside the scrolling area, clear of the composer).
- Session search field "so cramped height wise that the icon barely fits": controls must never shrink below their height.
- `@` should autocomplete files and folders like Ctrl+K, Tab makes it a context block.
- "Open folder" must open Orvane's own File Explorer, not Windows'. File names in replies should be clickable.
- Split chats: a visible grip in the middle "breaks off the immersion". Mocks must keep the current Agent Sessions chat look. Divider-only variants (hover seam, open gap, shared header) were called "sloppy", without smooth animation. The owner asked whether they followed the Terminal reflow and Hyprland look and feel. Picked **Hyprland tiles** (UI Maker `agent-session-workspace` r4, saved as v2). It uses 10px gaps, 10px corners and a 2px border that fades to a steel-blue gradient on focus, with no drawn divider. New chats pop in from 87%. Everything reflows at once with easeOutQuint over 480ms; chats keep their state while they move. Lesson: when the owner names a reference such as Terminal reflow or Hyprland, study it (the code, the real config) before drawing.

## Board ideas rounds (research → Lab)

- After the Pinterest research and two Lab rounds (7 Agent sessions ideas, 6 workspace ideas): "overall I like the ideas you came up with for the UI and features" and had them built. This is the reference quality bar: `examples/thinking-trail.html` ... `examples/run-plan.html`.
- Lab tab strip overflowing under the Pick button "looks ugly": wrap "in a cool way". Nothing may run out of bounds.
- Round 3 workspace references accepted: [Notes text toolbar](https://www.pinterest.com/pin/688980443038284912/), [canvas time rail](https://www.pinterest.com/pin/688980443021846560/), [task properties](https://www.pinterest.com/pin/688980443038314073/) and [file details](https://www.pinterest.com/pin/688980443012828073/).
- Round 3 implementation picks: Notes Rewrite and Canvas Rewind. The owner asked for clearer intent in App Details and explanations in UI Maker. Use each Lab variant’s About field to explain where the feature appears and how the example works.
- The owner disliked the rectangle around the Canvas Rewind time rail. Show keyboard focus on the playhead itself.
- The owner passed on Canvas Map, Command Results, and Deploy Watch because they did not find those concepts useful.

## NetSuite File Cabinet history and compare (23.11.2026)

- Approved as mocked (UI Maker "File Cabinet history and compare", round r1): History and Compare as plain buttons in the existing edit bar, History opening a version menu (relative time, mono +/− line counts, "4 of 5 kept", Clear history in red text), and a side-by-side diff that replaces the editor with "Restore this version" / Close diff (Esc). Ported features keep the existing File Cabinet styling rather than a new look.

## Pinned chat, working step and pasted images (24.11.2026)

- Picked **Above the dock** for pinned chat. Keep the full-width header and centre the dock in the window. The panel stops above the dock and has a bounded width resize handle. Rejected shifting the header or dock to accommodate the panel.
- Picked **Replaces dot** for the working step. Use the existing full-size DNA helix. The rail connects dots to each other and leaves the helix clear above and below.
- Picked **Tiles** for pasted pictures. Show the picture in the composer and with the sent message, and open it in the image preview when clicked.

## Structured agent questions (24.11.2026)

- Approved both **Claude asks** and **Codex asks** in UI Maker. Keep the shared question tabs and keyboard shortcuts. Claude can offer multiple selections, notes and previews. Codex follows the question's single-choice, free-text or masked-input format.

## General

- Rejected the first **Continue with another model** mock and asked for a higher standard of mockup. Asked to remove the standing permission blurb from the chat composer.

- "Everything is custom here": no standard HTML date/time selectors, no native arrows on scrollbars ("the ugly standard html arrows").
- Scrollbars that do not match the app are "so annoying to have to catch and fix over and over": one global scrollbar style.
- Wants options to choose from for design questions, then decides. Do not pick for them when the choice is taste.

## Continue with another model (24.11.2026)

- After Codex's two mocks, picked Claude's round r3 ("Where you land, how you find the source") and asked to build both variants, **Sessions app** and **Pinned chat**: "you mogged him". What won: the ⋯ menu turning into a searchable model list whose footer names the destination, the draft landing beside the source (split tile) or in the panel, a reference card with the last request/reply/files/open question and an inline transcript, the `@session` chip marked full transcript, two-way header links (from … / continued in …), indenting in the session list, a Back to draft bar in the pinned chat, and a first turn whose reference shows as a chip.
- Split session tiles resize by dragging the empty gap between them, like the Terminal's splits. No drawn handle or grip.

## Orvane Host (24.11.2026)

- Rejected the first laptop Host UI because it did not look like Orvane. Use desktop Agent Sessions as the reference for the Host shell, session list, transcript and composer.
## Multiple Claude subscriptions (25.11.2026)

- Approved Claude's three mocks in UI Maker `claude-accounts`, round r1: **Account pill**, **Settings accounts**, and **Two at once**. The owner said "I love his mocks implement them". Implement their existing composer account picker, inline profile setup/sign-in in Settings, and profile-bound concurrent session labels literally. Switching the account starts a blank new chat; existing chats keep their original account.

## Choosing a Claude account (26.11.2026)

- Asked to improve choosing which Claude profile new chats use and said "make them in ui mock first". Picked **Row choice** in UI Maker `claude-accounts`, round r2 (saved as v2): always-visible radio controls per row, the selected row marked New chats, account details on their own line and an inline rename pencil. Also asked for renaming existing profiles and a clear gap between the session list and the Settings footer. **Default picker** was unselected, not explicitly rejected.

## Browser loading and source passages (26.11.2026)

- Asked Claude to mock both features first. Picked **Ring stop** in UI Maker `browser-loading/r1` and **Source widget** in `browser-source-highlights/r1` (both saved as v2). Loading uses a thin ring around the toolbar X and tab tile, returning to Reload. Source excerpts use a compact stepper/popover with exact quotes, click-to-scroll, current-tab scope and an honest missing-passage state. Wants this as a baked-in browser capability agents can invoke, rather than one-off page code. Also wants discarded tabs to revive automatically on return, retaining the reading position. The other mock variants were unselected, not explicitly rejected.
## Workspace appearance (26.11.2026)

- The owner said “I love the settings panel” and approved **Settings Panel** from UI Maker `theme-settings/r1`. Implement it inside Workspace settings with the draft preview on the real canvas, palette editing, background controls, and the Apply and Discard footer.
- The owner called out the header becoming hard to read over a video background. Keep the header controls readable on light and dark footage, with frost behind the header cluster.
- Asked to remove the top-left logo section entirely: no frosted "orvane" wordmark and no "Personal canvas" label. The Orvane mark lives only in the dock, as the Center canvas button. The frameless window still drags from that empty top-left spot. In Plain mode the header has no frost band; video and code backgrounds keep the frost behind the controls.
- Palettes must visibly theme Orvane's own dock, floating panels, menus and dropdowns (surfaces, text, accents), not only the canvas. App content, per-app colors, warning colors and Browser pages keep their own colors.
- Appearance is an Orvane setting: its entry sits in Workspace options' settings area (with Window and Keyboard shortcuts), not among the Create-app shortcuts.
- The owner rejected the Terminal text halo and picked **Auto tint** from UI Maker `theme-settings/r2` for Terminal over wallpaper. Use smoked glass with light text over dark wallpaper, light frost over light wallpaper, and the existing glass on Plain.

## Hard rule: no edge-stripe accents (27.11.2026)

- On a log row with a coloured bar down its left edge, cut by the row's rounded corners: "I want you to forget about it, it is awful; from now on the design will not be accepted if it has this pattern anywhere on it."
- Never use a coloured stripe or bar on one edge of a card, row, message or code line (`box-shadow: inset 2px 0 0 …`, `border-left: 2-4px solid …`), rounded or not. Show state with a soft full-row tint, a small dot or a level label instead.

## Header pill on Plain (27.11.2026)

- Reverses the earlier "In Plain mode the header has no frost band": the owner found the Groups / Layouts header cluster "completely transparent" on Plain and asked for it to look like it does over Image, Video and Code. The frosted pill behind `.top-actions` now shows on every background.

## Pinned chat bubble character (27.11.2026)

- Picked **Reader** (UI Maker `pinned-chat-bubble` r1, saved as v2): the existing two-eyed face, eyes reading while working, tilt + double blink + breathing amber dot while waiting, ^ ^ eyes and a drawn tick when done.
- Asked to make it "more expressive" and rejected round r2 (brows, mouth, cheeks, catch-lights): "I didn't mean to give them an actual face, I meant the animations." Lesson: "expressive" means richer motion on the same design, not added features or details. Round r3 keeps the face and varies only the motion.

## Canvas dot grid (27.11.2026)

- Show the canvas dot grid only with a Plain background. Image, Video, and Code animation backgrounds have no grid overlay.

## Workspace dock Auto tint (27.11.2026)

- Apply Terminal's wallpaper Auto tint to the bottom app dock, the header controls, and the left board tools. Use the same instant, opaque hover fill across all three and one stronger selected treatment that stays visible under the pointer and after it leaves.
- With a palette on Image and Video backgrounds (Auto tint), the dock, header pill and board tools follow the palette completely: the bar glass, hover and selected fills, and text, on light and dark wallpapers alike. The Orvane palette keeps the neutral Terminal glass.
- The dock grows to fit its tabs before moving extras into the ⋯ menu; a tab is never cut off.
- The Appearance settings and Your workspace panels follow the same Auto tint: the same palette glass as the dock, the same hover and selected fills, and light text on dark wallpapers.
- AI launcher: rejected a glass frame with opaque folder and composer cards stacked inside ("so ugly"). Picked "One glass" (UI Maker theme-settings r3): the whole launcher is the dock's Auto tint glass, the folder row and composer are faint fields on it, light text on dark wallpaper, and a clearly readable placeholder.

## AI launcher popups on Auto tint (28.11.2026)

- Every menu and popup the launcher opens (provider, model, effort, usage, context, account chip, account picker, the chat's ⋯ menu, Continue picker) uses one style: dark glass with light text over a dark wallpaper, light over a light one, and the same hover fill and text as the launcher. One popup that looks different ("why does it have a different theme than the other drop downs") counts as a bug.
- Hover check means every palette (Orvane, Sage, Sand, Harbor, Heather) on Plain, light and dark wallpaper, with the text inside a hovered control (hex codes, details, key hints) readable on the fill.
- Colour rows in Appearance: the hover fill has breathing room on both sides (it was "too low on the x axis").

## Your workspace: New app section (28.11.2026)

- Picked "Tile grid" (UI Maker workspace-panel-new-app r1) over Grouped list, Filter list and Even chips: the twelve Create buttons become a 3-column grid of icon tiles under a small "New app" label, without the word "Create". Then asked for a Search apps field on it (v3).
- The loose wrap of actions below it (Recover, Edit action wheel, Action library, Custom tools, Restore, Canvas rewind, backups) should also be redesigned ("improve this section with better variations"); round r2 is open.

## Project folder picker (30.11.2026)

- Called the old new-chat folder field "dogwater": a raw path field plus Browse, and a "Use this folder" button at the bottom of the list, is not a comfortable way to pick a folder.
- Picked "Start cards + Pinned popover" (UI Maker `project-folder-picker` r1) over "Two panes": a new chat shows the pinned projects as cards (Git workspaces plus folders pinned from the browser), Alt+1-9 picks one; "Other folder" (Alt+O) opens a popover with pinned rows on top, a clickable path, and folders you pick straight from the row (Enter), → to go inside. Wanted in Agent sessions and the AI launcher alike.

## NetSuite Bundles (01.12.2026)

- Rejected the environment chip (account ID, e.g. `1964539`) in the Bundles toolbar and breadcrumb: the NetSuite app's environment selector already shows which environment you are on, so repeating it inside a view is noise.

## No redundant information in views (03.12.2026)

- Rejected again, as a standing rule: the environment chip (`4027610_SB1`) in the NetSuite Records, Custom records, Scripts parameters and page-widget mocks. The NetSuite app's environment selector already shows it. Don't repeat in a view what the app around it already shows (environment, account, current app name); check the surrounding chrome before adding a label.

## NetSuite page widget (03.12.2026)

- Rejected the Ctrl+M widget's footer at 640px: the key hints ran into their labels ("Ctrl ↵NetSuite page") and past the edge. Hint rows must fit without overlapping or clipping: widen the panel (now 780px), give each hint its own keys-then-label group, and wrap to a second line rather than cut text.
- Wanted Magic NetSuite's saved (starred) Suitelets in the widget: save the Suitelet page you are on with its parameters, list saved ones even before typing, search deployed Suitelets, Ctrl+D to save or remove.
- Rejected again at 780px: a record's vendor and memo were cut with "…". Panel now 960px and record rows show their detail line in full (up to two lines). Tab must pick the typed record type without moving to it first, and never move focus out of the widget.

## UI Maker versions, compare and Lab (03.12.2026)

- Versions belong beside the section tabs (Review / Inspect / Compare / Lab), not in a strip at the bottom of the artboard. It must be obvious which version is open and which is the latest: the open one is the filled control, the newest carries a Latest tag, an older one says "of vN" and offers Go to vN.
- Called the one-sided Compare bar ("v3 against …") "really a mess". Compare is two-way: a Left and a Right version, a Swap button (S), and the open version follows the left side when swapping or choosing.
- Lab: once a variant is picked, the other variants leave the tabs for a Discarded list (still openable). Only the pick and its later iterations stay visible.
- Asked whether the header may wrap to a second row in a narrow app: "Keep one row, compact". In a narrow UI Maker the header drops what is reachable elsewhere (breadcrumb "Components /", version steppers and jump) and tightens its controls instead of wrapping.
