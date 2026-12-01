<script setup lang="ts">
import { SharedEventSource } from "../sharedEvents";
// Comp app: a composition built like an After Effects comp (server/comp.ts).
// Layers on the left, the live stage in the middle (the same player the
// comp_* tools render with), the selected layer or the camera on the right,
// and a short timeline with motion curves, loops and the camera push.
// Edits write comp.json through /__orvane/comp; an AI's comp_write shows up
// live through the event stream.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import CustomSelect from "./CustomSelect.vue";
import CustomNumber from "./CustomNumber.vue";
import { registerCommands } from "../commands";
import type { Block } from "../model";

type Motion = {
  drift?: { x?: number; y?: number; period: number };
  sway?: { deg: number; period: number; origin?: string };
  pulse?: { min: number; max: number; period: number };
  scale?: { amount: number; period: number };
  warp?: Warp;
};
type Warp = { amp?: number; period?: number; waves?: number; angle?: number; pin?: "top" | "bottom" | "left" | "right" | "none"; shade?: number; grid?: number };
type Layer = {
  id: string; name?: string; kind: "image" | "video" | "text" | "canvas" | "color";
  src?: string; text?: string; x?: number; y?: number; w?: number; h?: number;
  opacity?: number; blend?: string; depth?: number; visible?: boolean; filter?: string; motion?: Motion;
};
type Camera = { scale: number; period: number; origin?: [number, number]; lift?: number };
type Comp = { id: string; name: string; width: number; height: number; duration: number; camera?: Camera; grain?: number; vignette?: number; layers: Layer[] };
type Controller = {
  play(): void; pause(): void; seek(t: number): Promise<void>; fit(): void; update(c: Comp): boolean; destroy(): void;
  readonly time: number; readonly playing: boolean;
};

const props = defineProps<{ block: Block }>();
const API = "/__orvane/comp/";
const BLENDS = ["normal", "screen", "multiply", "overlay", "soft-light", "lighten", "darken", "color-dodge", "plus-lighter", "difference", "luminosity"];
const FPS = 30;

const root = ref<HTMLElement>();
const host = ref<HTMLElement>();
const stageBox = ref<HTMLElement>();
const comps = ref<{ id: string; name: string }[]>([]);
const comp = ref<Comp | null>(null);
const loaded = ref(false);
const error = ref("");
const note = ref("");
const selected = ref<string>("");
const time = ref(0);
const playing = ref(false);
const box = ref({ w: 0, h: 0 });
const ctl = shallowRef<Controller | null>(null);

const compId = computed({
  get: () => {
    try {
      return (JSON.parse(props.block.value || "{}") as { id?: string }).id || "";
    } catch {
      return "";
    }
  },
  set: (id: string) => {
    props.block.value = JSON.stringify({ id });
  },
});

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: "Not available." }));
  if (!r.ok) throw Error(data.error || "That did not work.");
  return data as T;
}

// ---------- player ----------
let playerReady: Promise<void> | undefined;
function loadPlayer() {
  return (playerReady ??= new Promise<void>((resolve, reject) => {
    if ((window as unknown as { mountComp?: unknown }).mountComp) return resolve();
    const s = document.createElement("script");
    s.src = API + "player.js";
    s.onload = () => resolve();
    s.onerror = () => reject(Error("The comp player did not load."));
    document.head.appendChild(s);
  }));
}
async function mount(keepTime = 0, keepPlaying = false) {
  if (!comp.value || !host.value) return;
  await loadPlayer();
  ctl.value?.destroy();
  const mountComp = (window as unknown as { mountComp: (h: HTMLElement, c: Comp, base: string, o: object) => Controller }).mountComp;
  ctl.value = mountComp(host.value, comp.value, `${API}a/${encodeURIComponent(comp.value.id)}/`, { contain: true });
  await ctl.value.seek(keepTime);
  time.value = keepTime;
  if (keepPlaying && visible) play();
}

async function load(id = compId.value, { remount = true } = {}) {
  try {
    comps.value = await call<{ id: string; name: string }[]>("list");
    if (!id) id = comps.value[0]?.id ?? "";
    if (!id) {
      comp.value = null;
      return;
    }
    const next = (await call<{ comp: Comp }>(`c/${encodeURIComponent(id)}`)).comp;
    const changedComp = comp.value?.id !== next.id;
    comp.value = next;
    if (compId.value !== id) compId.value = id;
    if (!selected.value || !next.layers.some((l) => l.id === selected.value) && selected.value !== "camera")
      selected.value = next.layers.at(-1)?.id ?? "";
    error.value = "";
    await nextTick();
    measure();
    if (changedComp || !ctl.value) await mount(0, false);
    else if (remount && !ctl.value.update(next)) await mount(ctl.value.time, ctl.value.playing);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loaded.value = true;
  }
}

// ---------- transport ----------
let raf = 0;
function tick() {
  if (ctl.value) time.value = ctl.value.time;
  raf = requestAnimationFrame(tick);
}
function play() {
  if (!ctl.value) return;
  ctl.value.play();
  playing.value = true;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(tick);
}
function pause() {
  ctl.value?.pause();
  playing.value = false;
  cancelAnimationFrame(raf);
  if (ctl.value) time.value = ctl.value.time;
}
const toggle = () => (playing.value ? pause() : play());
async function seek(t: number) {
  if (!comp.value || !ctl.value) return;
  const d = comp.value.duration || 1;
  t = ((t % d) + d) % d;
  const was = playing.value;
  if (was) pause();
  time.value = t;
  await ctl.value.seek(t);
  if (was) play();
}
const step = (frames: number) => seek(Math.round(time.value * FPS + frames) / FPS);
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;

// ---------- layers ----------
const rows = computed(() => (comp.value ? [...comp.value.layers].reverse() : []));
const layer = computed(() => comp.value?.layers.find((l) => l.id === selected.value));
const label = (l: Layer) => l.name || l.id;
const asset = (src?: string) => (src && comp.value ? `${API}a/${encodeURIComponent(comp.value.id)}/${src.split("/").map(encodeURIComponent).join("/")}` : "");

let writeTimer: ReturnType<typeof setTimeout> | undefined;
let pending: Record<string, Record<string, unknown>> = {};
let pendingCamera: Camera | null | undefined;
/** Applies a change at once in the stage, and writes comp.json shortly after. */
function patch(id: string, fields: Partial<Layer>) {
  const l = comp.value?.layers.find((x) => x.id === id);
  if (!l || !comp.value) return;
  Object.assign(l, fields);
  // turning warp on or off swaps the layer's element, which needs a remount
  if (ctl.value && !ctl.value.update(comp.value)) void mount(ctl.value.time, ctl.value.playing);
  pending[id] = { ...pending[id], ...fields };
  schedule();
}
function setCamera(next: Camera | null) {
  if (!comp.value) return;
  comp.value.camera = next ?? undefined;
  ctl.value?.update(comp.value);
  pendingCamera = next;
  schedule();
}
function schedule() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(flush, 180);
}
async function flush() {
  if (!comp.value) return;
  const body: Record<string, unknown> = {};
  const list = Object.entries(pending).map(([id, f]) => ({ id, ...f }));
  if (list.length) body.patch = list;
  if (pendingCamera !== undefined) body.camera = pendingCamera;
  pending = {};
  pendingCamera = undefined;
  if (!Object.keys(body).length) return;
  try {
    ignoreUntil = Date.now() + 900;
    await call(`c/${encodeURIComponent(comp.value.id)}`, body);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
const toggleLayer = (l: Layer) => patch(l.id, { visible: l.visible === false });
function moveSelection(dir: number) {
  const list = rows.value;
  const i = list.findIndex((l) => l.id === selected.value);
  const next = list[Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + dir))];
  if (next) selected.value = next.id;
}

// ---------- stage geometry ----------
function measure() {
  const r = stageBox.value?.getBoundingClientRect();
  if (r) box.value = { w: r.width, h: r.height };
  ctl.value?.fit();
}
const view = computed(() => {
  const c = comp.value;
  if (!c || !box.value.w) return { s: 0, x: 0, y: 0 };
  const s = Math.min(box.value.w / c.width, box.value.h / c.height);
  return { s, x: (box.value.w - c.width * s) / 2, y: (box.value.h - c.height * s) / 2 };
});
const selBox = computed(() => {
  const l = layer.value, c = comp.value, v = view.value;
  if (!l || !c || l.w === undefined && l.kind !== "image" && l.kind !== "video") return null;
  const w = l.w ?? c.width, h = l.h ?? c.height;
  return { left: v.x + (l.x ?? 0) * v.s, top: v.y + (l.y ?? 0) * v.s, width: w * v.s, height: h * v.s };
});
const zoom = computed(() => Math.round(view.value.s * 100));

// ---------- inspector helpers ----------
const motionLines = (m?: Motion) => {
  if (!m) return [];
  const out: { name: string; detail: string; period: number }[] = [];
  if (m.pulse) out.push({ name: "Pulse", detail: `${m.pulse.min}→${m.pulse.max} · ${m.pulse.period} s`, period: m.pulse.period });
  if (m.drift) out.push({ name: "Drift", detail: `${Math.hypot(m.drift.x ?? 0, m.drift.y ?? 0)} px · ${m.drift.period} s`, period: m.drift.period });
  if (m.sway) out.push({ name: "Sway", detail: `${m.sway.deg}° · ${m.sway.period} s`, period: m.sway.period });
  if (m.scale) out.push({ name: "Breathing", detail: `${m.scale.amount} · ${m.scale.period} s`, period: m.scale.period });
  if (m.warp) out.push({ name: "Warp", detail: `${m.warp.amp ?? 20} px · ${m.warp.period ?? 8} s`, period: m.warp.period ?? 8 });
  return out;
};
// Warp: the image bends on a live GPU mesh like cloth (comp-player.js). Defaults match the player.
const WARP_DEFAULT: Required<Omit<Warp, "grid">> = { amp: 20, period: 8, waves: 1.5, angle: 0, pin: "top", shade: 0.25 };
const pinOptions = ["top", "bottom", "left", "right", "none"].map((p) => ({ value: p, label: p === "none" ? "Nothing pinned" : `Pinned ${p}` }));
const warpOf = (l: Layer) => ({ ...WARP_DEFAULT, ...l.motion?.warp });
function setWarp(l: Layer, fields: Partial<Warp> | null) {
  const motion = { ...l.motion };
  if (fields) motion.warp = { ...warpOf(l), ...fields };
  else delete motion.warp;
  patch(l.id, { motion });
}
/** SVG path of a sine with this period across the comp's duration, w×h box. */
function wave(period: number, w: number, h: number, cycles?: number) {
  const d = comp.value?.duration || 12, n = 160;
  let p = `M0 ${h / 2}`;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * (cycles ? cycles * period : d);
    p += ` L${((i / n) * w).toFixed(1)} ${(h / 2 - (h / 2 - 2) * Math.sin((t / period) * Math.PI * 2)).toFixed(1)}`;
  }
  return p;
}
function cameraPath(w: number, h: number) {
  const c = comp.value?.camera, d = comp.value?.duration || 12;
  if (!c) return "";
  let p = "";
  for (let i = 0; i <= 160; i++) {
    const t = (i / 160) * d, q = (t % (c.period * 2)) / c.period, e = 0.5 - 0.5 * Math.cos(Math.PI * (q <= 1 ? q : 2 - q));
    p += `${i ? " L" : "M"}${((i / 160) * w).toFixed(1)} ${(h - 2 - e * (h - 4)).toFixed(1)}`;
  }
  return p;
}
const lanes = computed(() => {
  const c = comp.value;
  if (!c) return [];
  return [...c.layers].reverse().filter((l) => l.id === selected.value || l.kind === "video" || motionLines(l.motion).length);
});

// slider: pointer drag + arrow keys
function slide(e: PointerEvent, min: number, max: number, set: (v: number) => void) {
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const at = (x: number) => {
    const r = el.getBoundingClientRect();
    set(+(min + Math.max(0, Math.min(1, (x - r.left) / r.width)) * (max - min)).toFixed(2));
  };
  at(e.clientX);
  const move = (m: PointerEvent) => at(m.clientX);
  const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
}
function slideKey(e: KeyboardEvent, value: number, min: number, max: number, stepBy: number, set: (v: number) => void) {
  const k = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!k) return;
  e.preventDefault();
  e.stopPropagation();
  set(+Math.max(min, Math.min(max, value + k * stepBy * (e.shiftKey ? 10 : 1))).toFixed(2));
}

// ---------- timeline scrub ----------
function scrub(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const d = comp.value?.duration || 12;
  const at = (x: number) => {
    const r = el.getBoundingClientRect();
    void seek(Math.max(0, Math.min(0.999, (x - r.left) / r.width)) * d);
  };
  at(e.clientX);
  const move = (m: PointerEvent) => at(m.clientX);
  const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
}
const ticks = computed(() => {
  const d = comp.value?.duration || 12, every = d > 30 ? 5 : d > 14 ? 2 : 1, out: number[] = [];
  for (let t = every; t < d; t += every) out.push(t);
  return out;
});

// ---------- frame + export ----------
const busy = ref("");
async function renderFrame() {
  if (!comp.value || busy.value) return;
  busy.value = "frame";
  try {
    const r = await call<{ file: string }>(`frame/${encodeURIComponent(comp.value.id)}`, { t: +time.value.toFixed(2) });
    note.value = `Saved ${r.file}`;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = "";
  }
}
const exportOpen = ref(false);
const targets = ref<{ component: string; round: string; title: string }[]>([]);
const target = ref("");
const variantName = ref("");
async function openExport() {
  exportOpen.value = !exportOpen.value;
  if (!exportOpen.value) return;
  targets.value = await call<typeof targets.value>("lab-targets").catch(() => []);
  target.value ||= targets.value[0]?.component ?? "";
  variantName.value ||= comp.value?.id ?? "";
}
async function runExport() {
  if (!comp.value || !target.value || !/^[a-z0-9][a-z0-9-]*$/.test(variantName.value)) return;
  busy.value = "export";
  try {
    await call(`export/${encodeURIComponent(comp.value.id)}`, { component: target.value, variant: variantName.value, label: comp.value.name.slice(0, 24) });
    note.value = `Exported to ${target.value} as ${variantName.value}`;
    exportOpen.value = false;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = "";
  }
}
function closeExport(e: PointerEvent) {
  if (exportOpen.value && !(e.target as HTMLElement).closest?.(".cp-export, .cp-export-btn, .select-popover")) exportOpen.value = false;
}

// ---------- keys ----------
const typing = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input,textarea,[contenteditable=true],[role=combobox],.select-popover");
function onKey(e: KeyboardEvent) {
  if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === " ") toggle();
  else if (e.key === "ArrowRight") void step(e.shiftKey ? FPS : 1);
  else if (e.key === "ArrowLeft") void step(e.shiftKey ? -FPS : -1);
  else if (e.key === "ArrowDown") moveSelection(1);
  else if (e.key === "ArrowUp") moveSelection(-1);
  else if ((e.key === "h" || e.key === "H") && layer.value) toggleLayer(layer.value);
  else if (e.key === "c" || e.key === "C") selected.value = "camera";
  else if (e.key === "Escape" && exportOpen.value) exportOpen.value = false;
  else return;
  e.preventDefault();
}

// ---------- lifecycle ----------
let events: SharedEventSource | undefined;
let ignoreUntil = 0;
let visible = true;
let observer: IntersectionObserver | undefined;
let resize: ResizeObserver | undefined;
const stopCommands = registerCommands(`comp:${props.block.id}`, () =>
  comp.value
    ? [
        { id: `comp-play-${props.block.id}`, title: playing.value ? "Pause comp" : "Play comp", detail: comp.value.name, icon: playing.value ? "pause" : "play", hint: "Space", blockId: props.block.id, run: toggle },
        { id: `comp-frame-${props.block.id}`, title: "Save this frame as PNG", detail: comp.value.name, icon: "image", blockId: props.block.id, run: renderFrame },
        { id: `comp-export-${props.block.id}`, title: "Export comp to UI Maker Lab", detail: comp.value.name, icon: "download", blockId: props.block.id, run: openExport },
        ...(layer.value ? [{ id: `comp-hide-${props.block.id}`, title: layer.value.visible === false ? `Show ${label(layer.value)}` : `Hide ${label(layer.value)}`, detail: comp.value.name, icon: "eye", hint: "H", blockId: props.block.id, run: () => toggleLayer(layer.value!) }] : []),
        { id: `comp-camera-${props.block.id}`, title: "Camera settings", detail: comp.value.name, icon: "move", hint: "C", blockId: props.block.id, run: () => (selected.value = "camera") },
      ]
    : [],
);
async function refreshList() {
  try {
    comps.value = await call<{ id: string; name: string }[]>("list");
  } catch {}
}
onMounted(() => {
  void load();
  events = new SharedEventSource(API + "events");
  events.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data) as { id?: string };
      if (e.id === comp.value?.id && Date.now() > ignoreUntil) void load(comp.value!.id);
      else if (!comp.value) void load();
      // Another comp changed or was created: keep the comp picker's list current.
      else if (e.id !== comp.value.id) void refreshList();
    } catch {}
  };
  resize = new ResizeObserver(measure);
  if (stageBox.value) resize.observe(stageBox.value);
  observer = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    if (!visible && playing.value) pause();
  });
  if (root.value) observer.observe(root.value);
  document.addEventListener("pointerdown", closeExport, true);
  document.addEventListener("visibilitychange", hide);
});
function hide() {
  if (document.hidden && playing.value) pause();
}
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  clearTimeout(writeTimer);
  void flush();
  ctl.value?.destroy();
  events?.close();
  resize?.disconnect();
  observer?.disconnect();
  stopCommands();
  document.removeEventListener("pointerdown", closeExport, true);
  document.removeEventListener("visibilitychange", hide);
});
watch(compId, (id, old) => {
  if (id && id !== old && id !== comp.value?.id) {
    pause();
    void load(id);
  }
});
const compOptions = computed(() => comps.value.map((c) => ({ value: c.id, label: c.name })));
const blendOptions = BLENDS.map((b) => ({ value: b, label: b }));
const targetOptions = computed(() => targets.value.map((t) => ({ value: t.component, label: `${t.component} · ${t.title}` })));
</script>

<template>
  <div ref="root" class="cp" tabindex="-1" @keydown="onKey">
    <header class="cp-top">
      <template v-if="comp">
        <CustomSelect class="cp-pick" :model-value="comp.id" :options="compOptions" aria-label="Composition" @update:model-value="compId = $event" />
        <span class="cp-meta">{{ comp.width }} × {{ comp.height }} · {{ comp.duration }} s loop · {{ comp.layers.length }} layers</span>
      </template>
      <span v-else class="cp-name">Comp</span>
      <div class="cp-transport" role="toolbar" aria-label="Playback">
        <button class="cp-ib" type="button" title="Previous frame (←)" aria-label="Previous frame" :disabled="!comp" @click="step(-1)"><Icon name="back" :size="15" /></button>
        <button class="cp-ib cp-play" type="button" :title="playing ? 'Pause (Space)' : 'Play (Space)'" :aria-label="playing ? 'Pause' : 'Play'" :aria-pressed="playing" :disabled="!comp" @click="toggle"><Icon :name="playing ? 'pause' : 'play'" :size="14" /></button>
        <button class="cp-ib" type="button" title="Next frame (→)" aria-label="Next frame" :disabled="!comp" @click="step(1)"><Icon name="forward" :size="15" /></button>
        <span class="cp-time" aria-live="off">{{ clock(time) }} <span>/ {{ clock(comp?.duration ?? 0) }}</span></span>
      </div>
      <button class="cp-btn" type="button" title="Save this frame as a PNG in the comp's assets" :disabled="!comp || !!busy" @click="renderFrame"><Icon name="image" :size="14" />Frame</button>
      <button class="cp-btn cp-export-btn" type="button" title="Send to a UI Maker Lab round" :aria-expanded="exportOpen" :disabled="!comp" @click="openExport"><Icon name="download" :size="14" />Export to Lab</button>
      <div v-if="exportOpen" class="cp-export select-popover" role="dialog" aria-label="Export to Lab" @keydown.esc.stop="exportOpen = false">
        <template v-if="targets.length">
          <label class="cp-field-label">Open Lab round</label>
          <CustomSelect v-model="target" :options="targetOptions" aria-label="Lab round" inline />
          <label class="cp-field-label" for="cp-variant">Variant</label>
          <input id="cp-variant" v-model="variantName" class="cp-text" spellcheck="false" aria-label="Variant ID" @keydown.enter="runExport" />
          <button class="cp-btn cp-primary" type="button" :disabled="busy === 'export' || !/^[a-z0-9][a-z0-9-]*$/.test(variantName)" @click="runExport">Export</button>
        </template>
        <p v-else class="cp-faint">No UI Maker component has an open Lab round. Start one in UI Maker first.</p>
      </div>
    </header>

    <div v-if="!comp" class="cp-empty">
      <p v-if="!loaded">Loading…</p>
      <template v-else>
        <p class="cp-empty-title">No comps yet</p>
        <p class="cp-faint">Ask an AI connected to Orvane to build one with <code>comp_write</code>; it shows up here live.</p>
      </template>
    </div>

    <div v-else class="cp-main">
      <aside class="cp-rail">
        <div class="cp-sec">Layers</div>
        <div class="cp-list" role="listbox" aria-label="Layers">
          <div
            v-for="l in rows"
            :key="l.id"
            class="cp-row"
            :class="{ off: l.visible === false }"
            role="option"
            :aria-selected="l.id === selected"
            :title="l.id"
            @click="selected = l.id"
          >
            <button class="cp-eye" type="button" :title="l.visible === false ? 'Show (H)' : 'Hide (H)'" :aria-label="(l.visible === false ? 'Show ' : 'Hide ') + label(l)" :aria-pressed="l.visible !== false" @click.stop="toggleLayer(l)">
              <Icon :name="l.visible === false ? 'eye-off' : 'eye'" :size="14" />
            </button>
            <span v-if="l.kind === 'image'" class="cp-thumb" :style="{ backgroundImage: `url(${asset(l.src)})` }"></span>
            <video v-else-if="l.kind === 'video'" class="cp-thumb" :src="asset(l.src)" muted preload="metadata"></video>
            <span v-else class="cp-thumb live">{{ l.kind === "text" ? "Aa" : l.kind === "canvas" ? "{ }" : "" }}</span>
            <span class="cp-lname">{{ label(l) }}</span>
            <span class="cp-tag">{{ l.blend && l.blend !== "normal" ? l.blend : "" }}</span>
          </div>
        </div>
      </aside>

      <section class="cp-stagewrap">
        <div ref="stageBox" class="cp-stage">
          <div ref="host" class="cp-host"></div>
          <div v-if="selBox && selected !== 'camera'" class="cp-sel" :style="{ left: selBox.left + 'px', top: selBox.top + 'px', width: selBox.width + 'px', height: selBox.height + 'px' }"><i></i><i></i><i></i><i></i></div>
          <div
            v-if="selected === 'camera' && comp.camera"
            class="cp-origin"
            :style="{ left: view.x + (comp.camera.origin?.[0] ?? comp.width / 2) * view.s + 'px', top: view.y + (comp.camera.origin?.[1] ?? comp.height / 2) * view.s + 'px' }"
            title="Camera origin"
          ></div>
        </div>
        <span class="cp-zoom">{{ zoom }}%</span>
        <p v-if="error" class="cp-error" role="alert">{{ error }}</p>
        <p v-else-if="note" class="cp-note" role="status" @click="note = ''">{{ note }}</p>
      </section>

      <aside class="cp-insp" aria-label="Inspector">
        <template v-if="selected === 'camera'">
          <div class="cp-ititle">Camera</div>
          <div class="cp-isub">Push in and out, eased, with each layer moved by its depth</div>
          <template v-if="comp.camera">
            <div class="cp-field">
              <label>Push</label>
              <div class="cp-slider" role="slider" tabindex="0" aria-label="Camera push" aria-valuemin="1" aria-valuemax="1.2" :aria-valuenow="comp.camera.scale"
                @pointerdown="slide($event, 1, 1.2, (v) => setCamera({ ...comp!.camera!, scale: v }))"
                @keydown="slideKey($event, comp.camera.scale, 1, 1.2, 0.01, (v) => setCamera({ ...comp!.camera!, scale: v }))">
                <div class="fill" :style="{ width: ((comp.camera.scale - 1) / 0.2) * 100 + '%' }"></div><span class="val">{{ comp.camera.scale.toFixed(2) }}×</span>
              </div>
            </div>
            <div class="cp-field"><label>Period</label><div class="cp-num"><CustomNumber :model-value="comp.camera.period" :min="1" :max="600" aria-label="Camera period in seconds" @update:model-value="setCamera({ ...comp!.camera!, period: $event })" /><b>s</b></div></div>
            <div class="cp-field"><label>Origin</label><div class="cp-pair">
              <div class="cp-num"><b>X</b><CustomNumber :model-value="comp.camera.origin?.[0] ?? comp.width / 2" :step="10" aria-label="Camera origin X" @update:model-value="setCamera({ ...comp!.camera!, origin: [$event, comp!.camera!.origin?.[1] ?? comp!.height / 2] })" /></div>
              <div class="cp-num"><b>Y</b><CustomNumber :model-value="comp.camera.origin?.[1] ?? comp.height / 2" :step="10" aria-label="Camera origin Y" @update:model-value="setCamera({ ...comp!.camera!, origin: [comp!.camera!.origin?.[0] ?? comp!.width / 2, $event] })" /></div>
            </div></div>
            <div class="cp-field"><label>Lift</label><div class="cp-num"><CustomNumber :model-value="comp.camera.lift ?? 0" :min="-200" :max="200" aria-label="Camera lift in pixels" @update:model-value="setCamera({ ...comp!.camera!, lift: $event })" /><b>px</b></div></div>
            <div class="cp-sec">Depth by layer</div>
            <div class="cp-depths">
              <div v-for="l in rows" :key="l.id" class="cp-depth"><span>{{ label(l) }}</span><span class="cp-bar"><i :style="{ width: Math.min(1, (l.depth ?? 1)) * 100 + '%' }"></i></span><span class="cp-mono">{{ (l.depth ?? 1).toFixed(2) }}</span></div>
            </div>
            <button class="cp-btn cp-wide" type="button" @click="setCamera(null)">Turn camera off</button>
          </template>
          <button v-else class="cp-btn cp-wide" type="button" @click="setCamera({ scale: 1.04, period: 20, origin: [comp.width / 2, comp.height / 2] })">Add camera push</button>
        </template>
        <template v-else-if="layer">
          <div class="cp-ititle">{{ label(layer) }}</div>
          <div class="cp-isub">{{ layer.kind }} layer<template v-if="layer.kind === 'canvas'"> · live code</template></div>
          <div v-if="layer.src" class="cp-field"><label>Source</label><span class="cp-chip" :title="layer.src">{{ layer.src.split("/").pop() }}</span></div>
          <div v-else-if="layer.kind === 'canvas'" class="cp-field"><label>Code</label><span class="cp-chip">draw(x, t, W, H)</span></div>
          <div v-else-if="layer.kind === 'text'" class="cp-field"><label>Text</label><span class="cp-chip">{{ layer.text }}</span></div>
          <div class="cp-field"><label>Blend</label><CustomSelect :model-value="layer.blend || 'normal'" :options="blendOptions" aria-label="Blend mode" @update:model-value="patch(layer!.id, { blend: $event })" /></div>
          <div class="cp-field">
            <label>Opacity</label>
            <div class="cp-slider" role="slider" tabindex="0" aria-label="Opacity" aria-valuemin="0" aria-valuemax="1" :aria-valuenow="layer.opacity ?? 1"
              @pointerdown="slide($event, 0, 1, (v) => patch(layer!.id, { opacity: v }))"
              @keydown="slideKey($event, layer.opacity ?? 1, 0, 1, 0.01, (v) => patch(layer!.id, { opacity: v }))">
              <div class="fill" :style="{ width: (layer.opacity ?? 1) * 100 + '%' }"></div><span class="val">{{ (layer.opacity ?? 1).toFixed(2) }}</span>
            </div>
          </div>
          <div class="cp-field">
            <label>Depth</label>
            <div class="cp-slider" role="slider" tabindex="0" aria-label="Parallax depth" aria-valuemin="0" aria-valuemax="1.5" :aria-valuenow="layer.depth ?? 1"
              @pointerdown="slide($event, 0, 1.5, (v) => patch(layer!.id, { depth: v }))"
              @keydown="slideKey($event, layer.depth ?? 1, 0, 1.5, 0.01, (v) => patch(layer!.id, { depth: v }))">
              <div class="fill" :style="{ width: ((layer.depth ?? 1) / 1.5) * 100 + '%' }"></div><span class="val">{{ (layer.depth ?? 1).toFixed(2) }}</span>
            </div>
          </div>
          <template v-if="layer.kind !== 'canvas' || layer.w !== undefined">
            <div class="cp-field"><label>Position</label><div class="cp-pair">
              <div class="cp-num"><b>X</b><CustomNumber :model-value="layer.x ?? 0" aria-label="X" @update:model-value="patch(layer!.id, { x: $event })" /></div>
              <div class="cp-num"><b>Y</b><CustomNumber :model-value="layer.y ?? 0" aria-label="Y" @update:model-value="patch(layer!.id, { y: $event })" /></div>
            </div></div>
            <div class="cp-field"><label>Size</label><div class="cp-pair">
              <div class="cp-num"><b>W</b><CustomNumber :model-value="layer.w ?? comp.width" :min="1" aria-label="Width" @update:model-value="patch(layer!.id, { w: $event })" /></div>
              <div class="cp-num"><b>H</b><CustomNumber :model-value="layer.h ?? comp.height" :min="1" aria-label="Height" @update:model-value="patch(layer!.id, { h: $event })" /></div>
            </div></div>
          </template>
          <div v-if="layer.filter" class="cp-field"><label>Filter</label><span class="cp-mono cp-box" :title="layer.filter">{{ layer.filter }}</span></div>
          <div class="cp-sec">Motion</div>
          <div v-for="m in motionLines(layer.motion)" :key="m.name" class="cp-motion">
            <div class="cp-mh">{{ m.name }} <span>{{ m.detail }}</span></div>
            <svg viewBox="0 0 220 26" preserveAspectRatio="none"><path :d="wave(m.period, 220, 26, 2.5)" /></svg>
          </div>
          <p v-if="!motionLines(layer.motion).length" class="cp-isub">None. An AI can add drift, sway, pulse, breathing or warp with comp_write.</p>
          <template v-if="layer.kind === 'image'">
            <template v-if="layer.motion?.warp">
              <div class="cp-sec">Warp</div>
              <div class="cp-field"><label>Reach</label><div class="cp-num"><CustomNumber :model-value="warpOf(layer).amp" :min="-400" :max="400" aria-label="Warp reach in pixels" @update:model-value="setWarp(layer!, { amp: $event })" /><b>px</b></div></div>
              <div class="cp-field"><label>Period</label><div class="cp-num"><CustomNumber :model-value="warpOf(layer).period" :min="0.5" :max="600" :step="0.5" aria-label="Warp period in seconds" @update:model-value="setWarp(layer!, { period: $event })" /><b>s</b></div></div>
              <div class="cp-field"><label>Waves</label><div class="cp-num"><CustomNumber :model-value="warpOf(layer).waves" :min="0" :max="12" :step="0.1" aria-label="Wavelengths across the layer" @update:model-value="setWarp(layer!, { waves: $event })" /></div></div>
              <div class="cp-field"><label>Direction</label><div class="cp-num"><CustomNumber :model-value="warpOf(layer).angle" :min="-360" :max="360" :step="5" aria-label="Wave direction in degrees" @update:model-value="setWarp(layer!, { angle: $event })" /><b>°</b></div></div>
              <div class="cp-field"><label>Pin</label><CustomSelect :model-value="warpOf(layer).pin" :options="pinOptions" aria-label="Pinned edge" @update:model-value="setWarp(layer!, { pin: $event as Warp['pin'] })" /></div>
              <div class="cp-field">
                <label>Shading</label>
                <div class="cp-slider" role="slider" tabindex="0" aria-label="Fold shading" aria-valuemin="0" aria-valuemax="1" :aria-valuenow="warpOf(layer).shade"
                  @pointerdown="slide($event, 0, 1, (v) => setWarp(layer!, { shade: v }))"
                  @keydown="slideKey($event, warpOf(layer).shade, 0, 1, 0.01, (v) => setWarp(layer!, { shade: v }))">
                  <div class="fill" :style="{ width: warpOf(layer).shade * 100 + '%' }"></div><span class="val">{{ warpOf(layer).shade.toFixed(2) }}</span>
                </div>
              </div>
              <button class="cp-btn cp-wide" type="button" @click="setWarp(layer!, null)">Remove warp</button>
            </template>
            <button v-else class="cp-btn cp-wide" type="button" @click="setWarp(layer!, {})">Add warp</button>
          </template>
        </template>
      </aside>
    </div>

    <footer v-if="comp" class="cp-tl">
      <div class="cp-names">
        <div :class="{ on: selected === 'camera' }" @click="selected = 'camera'">Camera push</div>
        <div v-for="l in lanes" :key="l.id" :class="{ on: l.id === selected }" @click="selected = l.id">{{ label(l) }}</div>
      </div>
      <div class="cp-lanes" @pointerdown="scrub">
        <div class="cp-ruler"><span v-for="t in ticks" :key="t" :style="{ left: (t / comp.duration) * 100 + '%' }">{{ t }}s</span></div>
        <div class="cp-lane" :class="{ on: selected === 'camera' }">
          <svg v-if="comp.camera" viewBox="0 0 1000 18" preserveAspectRatio="none"><path :d="cameraPath(1000, 18)" /></svg>
          <div v-else class="cp-bar off"></div>
        </div>
        <div v-for="l in lanes" :key="l.id" class="cp-lane" :class="{ on: l.id === selected }">
          <div v-if="l.kind === 'video'" class="cp-bar vid"></div>
          <svg v-else-if="motionLines(l.motion).length" viewBox="0 0 1000 18" preserveAspectRatio="none"><path :d="wave(motionLines(l.motion)[0]!.period, 1000, 18)" /></svg>
          <div v-else class="cp-bar"></div>
        </div>
        <div class="cp-ph" :style="{ left: (time / comp.duration) * 100 + '%' }"></div>
        <div class="cp-keys"><span><kbd>Space</kbd>play</span><span><kbd>← →</kbd>frame</span><span><kbd>H</kbd>hide</span><span><kbd>C</kbd>camera</span></div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.cp {
  --canvas: #e9edf0; --app: #f7f9fa; --raised: #fbfcfd; --strong: #273f50; --text: #455968; --muted: #5d7381; --faint: #8296a2;
  --accent: #6f8998; --run: #365f78; --link: #385d76; --line: #e3eaee; --border: #dbe5eb; --pop: #d3dee5; --chip: #e6eef3;
  --select: #e4edf2; --hover: #eef3f6; --fail: #a0624f; --mono: "Cascadia Code", Consolas, monospace;
  height: 100%; min-height: 0; display: grid; grid-template-rows: 40px minmax(0, 1fr) auto; background: var(--app);
  color: var(--text); font-size: 13px; line-height: 1.5; outline: none; position: relative; overflow: hidden;
}
.cp button { font: inherit; color: inherit; cursor: pointer; border: 0; background: none; }
.cp button:disabled { cursor: default; opacity: .5; }
.cp-top { display: flex; align-items: center; gap: 10px; padding: 0 10px 0 12px; border-bottom: 1px solid var(--line); position: relative; }
.cp-top :deep(.cp-pick) { width: 190px; flex: none; }
.cp-name { font-weight: 600; color: var(--strong); }
.cp-meta { min-width: 0; color: var(--faint); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cp-transport { margin: 0 auto; display: flex; align-items: center; gap: 6px; }
.cp-ib { width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); }
.cp-ib:hover:not(:disabled) { background: var(--hover); color: var(--strong); }
.cp-ib.cp-play { background: var(--run); color: #fff; }
.cp-ib.cp-play:hover:not(:disabled) { background: #2f5469; color: #fff; }
.cp-ib:focus-visible, .cp-btn:focus-visible, .cp-eye:focus-visible, .cp-slider:focus-visible { outline: 2px solid #7b97a7; outline-offset: 1px; }
.cp-time { white-space: nowrap; font: 12px var(--mono); color: var(--strong); font-variant-numeric: tabular-nums; min-width: 118px; text-align: center; }
.cp-time span { color: var(--faint); }
.cp .cp-btn { height: 26px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--pop); background: var(--raised); font-size: 12.5px; color: var(--text); display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.cp .cp-btn:hover:not(:disabled) { background: var(--hover); }
.cp .cp-btn.cp-primary { background: var(--run); border-color: var(--run); color: #fff; justify-content: center; }
.cp .cp-btn.cp-primary:hover:not(:disabled) { background: #2f5469; }
.cp-export { position: absolute; right: 10px; top: 38px; width: 280px; padding: 10px; display: grid; gap: 6px; z-index: 20; }
.cp-field-label { font: 600 10.5px/1.2 Inter, sans-serif; text-transform: uppercase; letter-spacing: .04em; color: #7a8f9b; margin-top: 2px; }
.cp-text { height: 28px; border: 1px solid var(--border); border-radius: 7px; background: var(--raised); padding: 0 8px; font: 12px var(--mono); color: var(--strong); outline: none; }
.cp-text:focus { border-color: #7b97a7; }
.cp-faint { color: var(--faint); font-size: 12px; margin: 0; }
.cp-empty { grid-row: 2 / 4; display: grid; place-content: center; text-align: center; gap: 4px; }
.cp-empty p { margin: 0; }
.cp-empty-title { color: var(--strong); font-weight: 600; }
.cp-empty code { font: 11.5px var(--mono); background: var(--chip); color: var(--link); padding: 1px 5px; border-radius: 5px; }
.cp-main { display: grid; grid-template-columns: 248px minmax(0, 1fr) 256px; min-height: 0; }
.cp-rail { border-right: 1px solid var(--line); display: flex; flex-direction: column; min-height: 0; }
.cp-sec { display: flex; align-items: center; height: 34px; padding: 0 12px; font: 600 10.5px/1 Inter, sans-serif; text-transform: uppercase; letter-spacing: .04em; color: #7a8f9b; flex: none; }
.cp-list { overflow: auto; padding: 0 6px 8px; }
.cp-row { display: grid; grid-template-columns: 18px 40px minmax(0, 1fr) auto; align-items: center; gap: 8px; height: 34px; padding: 0 6px; border-radius: 6px; cursor: default; }
.cp-row:hover { background: var(--hover); }
.cp-row[aria-selected="true"] { background: var(--select); }
.cp-row[aria-selected="true"] .cp-lname { color: var(--strong); }
.cp-row.off .cp-thumb, .cp-row.off .cp-lname { opacity: .45; }
.cp-eye { width: 18px; height: 18px; display: grid; place-items: center; color: var(--accent); border-radius: 4px; }
.cp-eye:hover { color: var(--strong); }
.cp-thumb { width: 40px; height: 22px; border-radius: 4px; background: #2b2f33 center / cover no-repeat; box-shadow: inset 0 0 0 1px #0000001a; object-fit: cover; display: block; }
.cp-thumb.live { background: #f2f6f8; display: grid; place-items: center; color: var(--accent); font: 10px var(--mono); box-shadow: inset 0 0 0 1px var(--border); }
.cp-lname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.cp-tag { font: 10.5px var(--mono); color: var(--faint); }
.cp-stagewrap { background: #dfe5e9; position: relative; min-width: 0; min-height: 0; padding: 18px; }
.cp-stage { position: relative; width: 100%; height: 100%; }
.cp-host { position: absolute; inset: 0; overflow: hidden; }
.cp-host :deep(.comp-stage) { border-radius: 4px; box-shadow: 0 1px 2px #263f5512, 0 10px 30px #263f551c; }
.cp-sel { position: absolute; border: 1px solid #9fc0d3; box-shadow: 0 0 0 1px #0000002e; pointer-events: none; }
.cp-sel i { position: absolute; width: 7px; height: 7px; background: #fff; border: 1px solid var(--run); border-radius: 2px; }
.cp-sel i:nth-child(1) { left: -4px; top: -4px; } .cp-sel i:nth-child(2) { right: -4px; top: -4px; }
.cp-sel i:nth-child(3) { left: -4px; bottom: -4px; } .cp-sel i:nth-child(4) { right: -4px; bottom: -4px; }
.cp-origin { position: absolute; width: 15px; height: 15px; margin: -8px 0 0 -8px; border: 1.5px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px #0006; pointer-events: none; }
.cp-origin::before, .cp-origin::after { content: ""; position: absolute; background: #fff; left: 6px; top: -7px; width: 1px; height: 27px; }
.cp-origin::after { left: -7px; top: 6px; width: 27px; height: 1px; }
.cp-zoom { position: absolute; right: 10px; bottom: 4px; font: 11px var(--mono); color: var(--muted); }
.cp-error, .cp-note { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); margin: 0; padding: 4px 10px; border-radius: 7px; background: var(--raised); font-size: 12px; box-shadow: 0 4px 12px #263f5518; max-width: 80%; }
.cp-error { color: var(--fail); }
.cp-note { color: var(--muted); cursor: default; }
.cp-insp { border-left: 1px solid var(--line); overflow: auto; padding-bottom: 12px; }
.cp-ititle { padding: 10px 12px 0; font-weight: 600; color: var(--strong); }
.cp-isub { padding: 0 12px 6px; color: var(--faint); font-size: 12px; margin: 0; }
.cp-field { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: center; gap: 8px; padding: 4px 12px; font-size: 12.5px; }
.cp-field > label { color: var(--muted); }
.cp-chip { display: inline-block; height: 22px; line-height: 22px; padding: 0 7px; border-radius: 6px; background: var(--chip); color: var(--link); font: 11.5px var(--mono); max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; justify-self: start; }
.cp-slider { height: 22px; border-radius: 7px; background: #eef3f6; position: relative; overflow: hidden; cursor: ew-resize; touch-action: none; }
.cp-slider .fill { position: absolute; inset: 0 auto 0 0; background: linear-gradient(90deg, #e1ebf1, #c9d9e3); }
.cp-slider .val { position: absolute; right: 7px; top: 0; line-height: 22px; font: 11.5px var(--mono); color: var(--strong); }
.cp-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
/* Paired fields are short numbers: arrow keys step them, the stepper buttons would hide the value. */
.cp-pair :deep(.number-stepper) { display: none; }
.cp-pair :deep(.number-field input) { padding-inline: 6px; }
.cp-num { display: flex; align-items: center; gap: 4px; min-width: 0; }
.cp-num b { font: 500 10.5px Inter, sans-serif; color: var(--faint); }
.cp-num :deep(.number-field) { flex: 1; min-width: 0; }
.cp-mono { font: 11.5px var(--mono); color: var(--strong); }
.cp-box { height: 26px; line-height: 24px; border: 1px solid var(--border); border-radius: 7px; background: var(--raised); padding: 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cp-motion { margin: 4px 12px 0; border: 1px solid #dbe5ea; border-radius: 8px; background: #f2f6f8; padding: 6px 8px; }
.cp-mh { display: flex; justify-content: space-between; font-size: 12px; color: var(--strong); font-weight: 550; }
.cp-mh span { font: 11px var(--mono); color: var(--faint); font-weight: 400; }
.cp-motion svg { width: 100%; height: 26px; display: block; }
.cp-motion path, .cp-lane path { fill: none; stroke: var(--accent); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.cp-depths { padding: 0 12px; display: grid; gap: 2px; }
.cp-depth { display: grid; grid-template-columns: minmax(0, 1fr) 54px 34px; gap: 8px; align-items: center; height: 22px; font-size: 12px; }
.cp-depth span:first-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cp-depth .cp-bar { position: relative; height: 4px; border-radius: 2px; background: #e3eaee; }
.cp-depth .cp-bar i { position: absolute; inset: 0 auto 0 0; border-radius: 2px; background: var(--accent); }
.cp-depth .cp-mono { text-align: right; color: var(--faint); font-size: 11px; }
.cp .cp-wide { margin: 10px 12px 0; width: calc(100% - 24px); justify-content: center; }
.cp-tl { border-top: 1px solid var(--line); display: grid; grid-template-columns: 248px minmax(0, 1fr); height: 150px; min-height: 0; }
.cp-names { border-right: 1px solid var(--line); padding-top: 24px; overflow: hidden; }
.cp-names div { height: 24px; display: flex; align-items: center; padding: 0 12px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: default; }
.cp-names div:hover { background: var(--hover); }
.cp-names div.on { color: var(--strong); background: var(--select); }
.cp-lanes { position: relative; overflow: hidden; cursor: col-resize; touch-action: none; }
.cp-ruler { height: 24px; border-bottom: 1px solid var(--line); position: relative; font: 10.5px var(--mono); color: var(--faint); }
.cp-ruler span { position: absolute; top: 5px; transform: translateX(-50%); }
.cp-lane { height: 24px; position: relative; }
.cp-lane.on { background: var(--select); }
.cp-lane svg { position: absolute; inset: 3px 0; width: 100%; height: 18px; }
.cp-lane .cp-bar { position: absolute; top: 5px; left: 0; right: 0; height: 14px; border-radius: 4px; background: #dce7ee; box-shadow: inset 0 0 0 1px #c9d9e3; opacity: .7; }
.cp-lane .cp-bar.vid { opacity: 1; background: repeating-linear-gradient(90deg, #d5e2ea 0 6px, #cddde7 6px 12px); }
.cp-lane .cp-bar.off { opacity: .35; }
.cp-ph { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--run); pointer-events: none; }
.cp-ph::before { content: ""; position: absolute; top: 0; left: -5px; width: 11px; height: 9px; background: var(--run); border-radius: 2px 2px 6px 6px; }
.cp-keys { position: absolute; right: 10px; bottom: 6px; display: flex; gap: 10px; font-size: 11px; color: var(--faint); pointer-events: none; background: #f7f9fae6; padding: 2px 4px; border-radius: 6px; }
.cp kbd { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 4px; border: 1px solid #d6e0e6; border-bottom-width: 2px; border-radius: 4px; background: #fbfcfd; font: 10.5px/1 var(--mono); color: var(--muted); margin-right: 3px; }
@media (prefers-reduced-motion: reduce) { .cp * { transition: none !important; } }
</style>

<style>
/* Fills its app, like the other built-in apps. */
.app-content:has(> .block-comp:only-child) { padding: 0; overflow: hidden; }
.app-content > .block-comp { display: flex; flex: 1; min-height: 420px; }
.app-content > .block-comp > * { flex: 1; min-width: 0; }
.block-comp:not(:only-child) { height: 620px; }
</style>
