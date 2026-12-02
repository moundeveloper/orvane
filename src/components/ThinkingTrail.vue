<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { isReplyPicture, replyPictureUrl, type AgentActivity } from "../agentSessions";
import ChatMarkdown from "./ChatMarkdown.vue";
import DnaHelix from "./DnaHelix.vue";

// While a run works, its steps read as a short story: a headline per step,
// one muted line of detail and the files it touched, with the text the agent
// writes in between, in the order it happened. The head (loader, state and
// elapsed time) comes from the caller and stays below the latest entry.
const props = defineProps<{
  items: AgentActivity[];
  /** Text written while working, each part after the step it followed. */
  texts?: { after: string; text: string }[];
  /** Session folder, for relative file paths. */
  base?: string;
  /** What the run is doing when no step is running, e.g. "Preparing request". */
  status?: string;
}>();
const emit = defineEmits<{ "view-image": [path: string] }>();

interface Step {
  id: string;
  status: AgentActivity["status"];
  title: string;
  mono: boolean;
  detail: string;
  files: { path: string; label: string }[];
}

const verbs: Record<string, [string, string]> = {
  Read: ["Reading", "Read"],
  Edit: ["Editing", "Edited"],
  MultiEdit: ["Editing", "Edited"],
  NotebookEdit: ["Editing", "Edited"],
  Write: ["Writing", "Wrote"],
  Grep: ["Searching for", "Searched for"],
  Glob: ["Finding files matching", "Found files matching"],
  WebFetch: ["Reading", "Read"],
  WebSearch: ["Searching the web for", "Searched the web for"],
  TodoWrite: ["Updating the plan", "Updated the plan"],
};
const firstLine = (text = "") => text.trim().split("\n", 1)[0]!.trim();
const clip = (text: string, limit = 200) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
function resolve(path: string) {
  const text = path.trim().replace(/\//g, "\\");
  if (/^(?:[a-z]:\\|\\\\)/i.test(text) || !props.base) return text;
  const parts = props.base.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const part of text.replace(/^\.\\/, "").split(/\\+/)) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("\\");
}
function host(url = "") {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function describe(item: AgentActivity): Step {
  const input = item.input ?? {};
  const done = item.status !== "running";
  const verb = verbs[item.label]?.[done ? 1 : 0];
  const step: Step = {
    id: item.id,
    status: item.status,
    title: item.label,
    mono: false,
    detail: "",
    files: [],
  };
  const file = input.file_path || input.notebook_path;
  if (file) {
    const line = input.offset && /^\d+$/.test(input.offset) ? `:${input.offset}` : "";
    step.files.push({ path: resolve(file), label: baseName(file) + line });
  }
  if (item.kind === "reasoning") {
    const summary = (item.summary ?? "").replace(/\*\*/g, "").trim();
    step.title = clip(firstLine(summary).replace(/:$/, ""), 120) || "Thinking";
    step.detail = clip(summary.slice(firstLine(summary).length).trim().replace(/\s+/g, " "));
  } else if (item.kind === "command") {
    step.title = input.description
      ? clip(firstLine(input.description), 120)
      : done
        ? "Ran a command"
        : "Running a command";
    step.detail = clip(firstLine(input.command));
  } else if (item.kind === "mcp") {
    step.title = item.label;
    step.mono = true;
  } else if (item.kind === "changes") {
    step.title = done ? "Changed files" : "Changing files";
    for (const row of (input.files ?? "").split("\n")) {
      const path = row.replace(/^\S+\s+/, "").trim();
      if (path) step.files.push({ path: resolve(path), label: baseName(path) });
    }
  } else if (item.label === "Task" || item.label === "Agent") {
    step.title = input.description
      ? clip(firstLine(input.description), 120)
      : done
        ? "Ran a subagent"
        : "Running a subagent";
  } else if (verb && file) {
    step.title = `${verb} ${baseName(file)}`;
  } else if (verb && input.pattern) {
    step.title = `${verb} “${clip(input.pattern, 60)}”`;
    if (input.path) step.detail = clip(input.path);
  } else if (verb && input.url) {
    step.title = `${verb} ${host(input.url)}`;
  } else if (verb && input.query) {
    step.title = `${verb} “${clip(input.query, 80)}”`;
  } else if (item.kind === "search" && input.query) {
    step.title = `${done ? "Searched the web for" : "Searching the web for"} “${clip(input.query, 80)}”`;
  } else if (verb && !Object.keys(input).length) {
    step.title = verb;
  } else {
    step.mono = item.kind === "tool";
  }
  if (item.status === "failed" && item.output)
    step.detail = clip(firstLine(item.output));
  else if (!step.detail && item.summary && item.kind !== "reasoning")
    step.detail = clip(firstLine(item.summary));
  return step;
}

type Entry = (Step & { text?: undefined }) | { id: string; text: string };
/** Steps and text parts in the order they happened. */
const entries = computed(() => {
  const ids = new Set(props.items.map((item) => item.id));
  const byStep = new Map<string, Entry[]>();
  const list: (AgentActivity | Entry)[] = [];
  // Parts whose step scrolled out of the run's list go first.
  let index = 0;
  for (const part of props.texts ?? []) {
    if (!part.text.trim()) continue;
    const entry = { id: `text:${index++}`, text: part.text };
    if (part.after && !ids.has(part.after)) list.push(entry);
    else {
      const group = byStep.get(part.after);
      if (group) group.push(entry);
      else byStep.set(part.after, [entry]);
    }
  }
  list.push(...(byStep.get("") ?? []));
  for (const item of props.items) list.push(item, ...(byStep.get(item.id) ?? []));
  if (props.status && !props.items.some((item) => item.status === "running"))
    list.push({ id: "status", status: "running", title: props.status, mono: false, detail: "", files: [] });
  return list;
});
// Long runs show their latest entries; the rest open on request.
const shown = 6;
const all = ref(false);
const hidden = computed(() => (all.value ? 0 : Math.max(0, entries.value.length - shown)));
const visible = computed((): Entry[] => entries.value.slice(hidden.value).map(
  (entry) => "kind" in entry ? describe(entry) : entry,
));
/** A step is working: the helix stands in its place on the rail, so the
 * head below the trail keeps only its label and time (slot prop). */
const stepWorking = computed(() => visible.value.some((entry) => entry.text === undefined && entry.status === "running"));
/** The rail joins finished steps' dots only: no line runs into the working
 * step's helix (from the step before it) or out of it. */
const joinsNext = computed(() => {
  const steps = visible.value.filter((entry) => entry.text === undefined);
  const next = new Map<string, boolean>();
  steps.forEach((step, index) => {
    const after = steps[index + 1];
    next.set(step.id, !!after && step.status !== "running" && after.status !== "running");
  });
  return next;
});
/** Text entries the rail runs through: between two joined dots. */
const railThrough = computed(() => {
  const through = new Set<string>();
  let open = false;
  for (const entry of visible.value) {
    if (entry.text === undefined) open = !!joinsNext.value.get(entry.id);
    else if (open) through.add(entry.id);
  }
  return through;
});

// Picture files show as a tile, like pasted pictures, and open full-window;
// one that does not load (missing, unreadable) stays a text chip.
const broken = reactive(new Set<string>());
const picture = (path: string) => isReplyPicture(path) && !broken.has(path);
function open(path: string) {
  window.dispatchEvent(
    new CustomEvent("orvane:open-link", {
      detail: { link: { kind: "file", target: path, label: baseName(path) } },
    }),
  );
}
</script>

<template>
  <section class="trail" aria-label="Run steps">
    <button v-if="hidden" type="button" class="trail-more" @click="all = true">
      {{ hidden === 1 ? "1 earlier step" : `${hidden} earlier steps` }}
    </button>
    <ol>
      <template v-for="step in visible" :key="step.id">
      <!-- What the agent wrote between steps, as it wrote it. -->
      <li v-if="step.text !== undefined" class="trail-text" :class="{ rail: railThrough.has(step.id) }">
        <ChatMarkdown class="cs-message-text" :text="step.text" :base="base" />
      </li>
      <li
        v-else
        class="trail-step"
        :class="[`is-${step.status}`, { joins: joinsNext.get(step.id) }]"
      >
        <!-- The working step: the helix in place of its dot (UI Maker
             "Working step helix", Replaces dot). -->
        <DnaHelix v-if="step.status === 'running'" class="rail-helix" />
        <span v-else class="dot" aria-hidden="true" />
        <div class="body">
          <h4 :class="{ mono: step.mono, shimmer: step.status === 'running' }">
            {{ step.title }}<template v-if="step.status === 'running'"
              ><span class="shade" :data-title="step.title" aria-hidden="true" /><span
                class="shine"
                :data-title="step.title"
                aria-hidden="true"
            /></template>
          </h4>
          <p v-if="step.detail">{{ step.detail }}</p>
          <div v-if="step.files.length" class="chips">
            <template v-for="file in step.files" :key="file.path + file.label">
            <button
              v-if="picture(file.path)"
              type="button"
              class="picture"
              :aria-label="`Open ${file.path}`"
              :title="`Preview ${file.path}`"
              @click="emit('view-image', file.path)"
            >
              <img :src="replyPictureUrl(file.path)" alt="" loading="lazy" @error="broken.add(file.path)" />
            </button>
            <button
              v-else
              type="button"
              class="chip"
              :title="step.title === 'Viewed image' ? `Preview ${file.path}` : `Show ${file.path} in Orvane`"
              @click="step.title === 'Viewed image' ? emit('view-image', file.path) : open(file.path)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 3h8l4 4v14H6z" />
                <path d="M14 3v4h4" />
              </svg>
              {{ file.label }}
            </button>
            </template>
          </div>
        </div>
      </li>
      </template>
    </ol>
    <!-- The loader follows the work: always below the latest entry. -->
    <div class="trail-head" :class="{ 'step-working': stepWorking }"><slot name="head" :step-working="stepWorking" /></div>
  </section>
</template>

<style scoped>
.trail {
  display: grid;
  gap: 2px;
  min-width: 0;
  animation: trail-fade 160ms ease-out;
}
.trail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-top: 4px;
}
.trail-head.step-working {
  padding-left: 50px;
}
.trail-text {
  position: relative;
  padding: 4px 0 6px 50px;
  min-width: 0;
}
.trail-more {
  justify-self: start;
  margin: 0 0 2px 50px;
  padding: 2px 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #6f8998;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.trail-more:hover {
  background: #e7eef2;
  color: #365f78;
}
.trail-more:focus-visible,
.chip:focus-visible {
  outline: 2px solid #6f8998;
  outline-offset: 1px;
}
ol {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.trail-step {
  position: relative;
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 10px;
  padding: 5px 0;
}
/* The rail joins each dot to the next step's dot. */
/* The rail joins a finished step's dot to the next one (through any text
   written between them); the working step's helix stands alone. */
.trail-step.joins::before,
.trail-text.rail::before {
  content: "";
  position: absolute;
  left: 19.5px;
  top: 21px;
  bottom: -6px;
  width: 1px;
  background: #d3dee5;
}
.trail-text.rail::before {
  top: -6px;
}
.rail-helix {
  justify-self: center;
  margin-top: 3px;
}
.dot {
  justify-self: center;
  margin-top: 5px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #fbfcfd;
  border: 1.5px solid #b6c7d1;
  box-sizing: border-box;
}
.is-completed .dot {
  background: #6f8998;
  border-color: #6f8998;
}
.is-running .dot {
  border-color: #365f78;
  box-shadow: 0 0 0 4px #365f781a;
}
.is-failed .dot {
  border-color: #b5524b;
  background: #f6e3e1;
}
.body {
  min-width: 0;
}
h4 {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  color: #455968;
}
.is-running h4 {
  color: #273f50;
}
.is-failed h4 {
  color: #8d3f39;
}
h4.mono {
  font-family: var(--cs-mono, "Cascadia Code", Consolas, monospace);
  font-size: 12px;
}
p {
  margin: 2px 0 0;
  max-width: 62ch;
  overflow-wrap: anywhere;
  font-size: 12.5px;
  line-height: 1.5;
  color: #8296a2;
}
.is-running p {
  color: #5d7381;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: #e6eef3;
  color: #385d76;
  font: 11.5px/1 var(--cs-mono, "Cascadia Code", Consolas, monospace);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.chip:hover {
  background: #dae6ed;
}
/* Same tile as a sent picture (AgentSessions .cs-picture). */
.picture {
  display: block;
  padding: 0;
  border: 1px solid #d3dee5;
  border-radius: 8px;
  background: #fff;
  overflow: hidden;
  box-shadow: 0 1px 2px #263f5512;
  cursor: zoom-in;
  transition: box-shadow 0.14s ease-out, border-color 0.14s ease-out;
}
.picture:hover {
  border-color: #9fb6c3;
  box-shadow: 0 4px 12px #263f5518;
}
.picture:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px #6f899840;
}
.picture img {
  display: block;
  width: 96px;
  height: 64px;
  object-fit: cover;
}
.chip svg {
  flex: none;
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* The running step's title shimmer, drawn exactly like the former gradient on
   clipped text (#273f50 with a #b4cad6 band at 40/50/60% of a 250% tile,
   1.8 s from 100% to -150%, tile repeating) but moved only by transform, so
   the compositor runs it. The gradient repainted every frame, and on a full
   canvas each repaint re-layerized the whole page: about 60% of the window's
   main thread while a turn ran.
   The title's own text is transparent (still there for find, selection and
   screen readers). Two CSS-content copies draw it: the light one in a window
   with the band's fade as its mask, the dark one in a window with the same
   fade as a hole. Each window slides with the band while its copy slides back
   by the same amount, so the letters stay put and light + dark always add up
   to the old gradient. Each window holds a second band (hole) 2.5 widths
   behind the first: the repeating tile showed that one too. Sizes are in
   title widths W: band 0.5W, light window 3W, dark window 4.75W. */
.is-running h4.shimmer {
  position: relative;
  overflow: hidden;
  color: transparent;
}
.shine,
.shade {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
}
.shine::before,
.shade::before {
  content: attr(data-title);
  position: absolute;
  top: 0;
}
.shine {
  left: 0;
  width: 300%;
  -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 8.333%, transparent 16.667%, transparent 83.333%, #000 91.667%, transparent 100%);
  mask-image: linear-gradient(90deg, transparent 0%, #000 8.333%, transparent 16.667%, transparent 83.333%, #000 91.667%, transparent 100%);
  animation: trail-shine 1.8s linear infinite;
}
.shine::before {
  left: 0;
  width: 33.3333%;
  color: #b4cad6;
  animation: trail-shine-copy 1.8s linear infinite;
}
.shade {
  left: -325%;
  width: 475%;
  -webkit-mask-image: linear-gradient(90deg, #000 15.789%, transparent 21.053%, #000 26.316%, #000 68.421%, transparent 73.684%, #000 78.947%);
  mask-image: linear-gradient(90deg, #000 15.789%, transparent 21.053%, #000 26.316%, #000 68.421%, transparent 73.684%, #000 78.947%);
  animation: trail-shade 1.8s linear infinite;
}
.shade::before {
  left: 68.421%;
  width: 21.0526%;
  color: #273f50;
  animation: trail-shade-copy 1.8s linear infinite;
}
@keyframes trail-shine {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(25%);
  }
}
@keyframes trail-shine-copy {
  from {
    transform: translateX(300%);
  }
  to {
    transform: translateX(-75%);
  }
}
@keyframes trail-shade {
  from {
    transform: translateX(-10.526%);
  }
  to {
    transform: translateX(68.421%);
  }
}
@keyframes trail-shade-copy {
  from {
    transform: translateX(50%);
  }
  to {
    transform: translateX(-325%);
  }
}
@keyframes trail-fade {
  from {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .trail {
    animation: none;
  }
  .picture {
    transition: none;
  }
  .is-running h4.shimmer {
    color: #273f50;
  }
  .shine,
  .shade {
    display: none;
  }
}
</style>
