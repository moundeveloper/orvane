<script setup lang="ts">
// NetSuite Bundles: the port of Magic NetSuite's bundle pages (UI Maker
// "NetSuite Bundles", round "Bundles full port"). One view, three states:
// the bundle list with the selected bundle beside it, a bundle's components
// with its SDF conversion, and the converted SDF project. Enter opens, Esc
// goes back. Data, conversions and their history live here so a conversion
// keeps being watched while the user moves between the states.
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, reactive, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import NetSuiteBundleDetail from "./NetSuiteBundleDetail.vue";
import NetSuiteSdfProject from "./NetSuiteSdfProject.vue";
import type { Block } from "../model";
import { copyText, message, type Row } from "../netsuiteScripts";
import { accountOf } from "../netsuiteWorkspace";
import {
  SDF_POLL_MS,
  SDF_WATCH_MS,
  bundlesCsv,
  conversionFinished,
  filterBundles,
  formatBytes,
  groupComponents,
  lookupIds,
  parseBundleContents,
  parseBundleList,
  sortBundles,
  type Bundle,
  type BundleComponent,
  type BundleSortKey,
  type BundleType,
  type CompareState,
  type ComponentsState,
  type Conversion,
  type ConversionRecord,
  type FileState,
  type SdfConversionStatus,
  type SdfFileState,
} from "../netsuiteBundles";

defineOptions({ name: "NetSuiteBundles" });
const props = defineProps<{
  block: Block;
  environment: string;
  /** The other signed-in environments, for the compare. */
  environments: { value: string; label: string }[];
  request: (op: string, args?: Record<string, unknown>) => Promise<Row>;
  requestFor: (environment: string, op: string, args?: Record<string, unknown>) => Promise<Row>;
  /** A bundle ID to select, e.g. from the NetSuite page widget. */
  initialBundle?: string;
}>();
const emit = defineEmits<{ "open-script": [script: { id: number; scriptid: string }]; "opened-initial": [] }>();

type View = "list" | "bundle" | "sdf";

const root = ref<HTMLElement>();
const searchField = ref<HTMLInputElement>();
const sdfProject = ref<{ reload(): void }>();
const view = ref<View>("list");
const bundles = shallowRef<Bundle[]>([]),
  loading = ref(false),
  error = ref(""),
  notice = ref("");
const search = ref(""),
  types = ref<BundleType[]>([]),
  sortKey = ref<BundleSortKey>("name"),
  descending = ref(false),
  selectedId = ref("");
const components = reactive(new Map<string, ComponentsState>());
const files = reactive(new Map<string, FileState>());
const conversions = reactive(new Map<string, Conversion>());
const compareTarget = ref("");
const compares = reactive(new Map<string, CompareState>());
const active = ref(true),
  now = ref(Date.now());
let generation = 0;

const visible = computed(() => sortBundles(filterBundles(bundles.value, search.value, types.value), sortKey.value, descending.value));
const counts = computed(() => ({
  installed: bundles.value.filter((b) => b.type === "installed").length,
  created: bundles.value.filter((b) => b.type === "created").length,
}));
const current = computed(() => bundles.value.find((b) => b.bundleId === selectedId.value) ?? null);
const currentComponents = computed(() => (current.value ? components.get(current.value.bundleId) : undefined));
const currentFile = computed(() => (current.value ? files.get(current.value.bundleId) : undefined));
const currentConversion = computed(() => (current.value ? conversions.get(current.value.bundleId) : undefined));
const categorySummary = computed(() => {
  const list = currentComponents.value?.list;
  if (!list) return [];
  const groups = groupComponents(list).sort((a, b) => b.total - a.total);
  const max = Math.max(1, ...groups.map((g) => g.total));
  return groups.map((g) => ({ label: g.category, total: g.total, share: g.total / max }));
});
const columns: { label: string; key: BundleSortKey }[] = [
  { label: "Name", key: "name" },
  { label: "Type", key: "type" },
  { label: "Bundle ID", key: "bundleId" },
  { label: "Version", key: "version" },
  { label: "App ID", key: "appId" },
  { label: "Abstract", key: "abstract" },
  { label: "Created by", key: "createdBy" },
  { label: "Created on", key: "createdOn" },
  { label: "Last update", key: "lastUpdate" },
];

/* ---------- Loading ---------- */
async function load() {
  const mine = ++generation;
  loading.value = true;
  error.value = "";
  const results = await Promise.allSettled(
    (["I", "S"] as const).map((bundleType) => props.request("bundles", { bundleType })),
  );
  if (mine !== generation) return;
  const list: Bundle[] = [];
  const failures: string[] = [];
  results.forEach((result, index) => {
    const type: BundleType = index === 0 ? "installed" : "created";
    if (result.status === "fulfilled") list.push(...parseBundleList(String(result.value?.csv ?? ""), type));
    else failures.push(`${type === "installed" ? "Installed" : "Created"} bundles: ${message(result.reason)}`);
  });
  bundles.value = list;
  error.value = failures.join(" · ");
  loading.value = false;
  if (!list.some((b) => b.bundleId === selectedId.value)) selectedId.value = visible.value[0]?.bundleId ?? "";
  if (view.value !== "list" && !current.value) view.value = "list";
}
/** Invalid scheduling of an older environment's answer is ignored by generation. */
async function loadComponents(id: string, force = false) {
  const state = components.get(id);
  if (!force && state && (state.list || state.loading)) return;
  const mine = generation;
  components.set(id, { loading: true, list: state?.list });
  try {
    const answer = await props.request("bundle-contents", { bundleId: Number(id) });
    if (mine === generation) components.set(id, { loading: false, list: parseBundleContents(String(answer?.csv ?? "")) });
  } catch (e) {
    if (mine === generation) components.set(id, { loading: false, error: message(e) });
  }
}
async function loadFile(id: string, force = false) {
  const state = files.get(id);
  if (!force && state && (state.state || state.loading)) return state.state;
  const mine = generation;
  files.set(id, { loading: true, state: state?.state });
  try {
    const answer = (await props.request("bundle-sdf-file", { bundleId: Number(id) })) as SdfFileState;
    if (mine === generation) files.set(id, { loading: false, state: answer });
    return answer;
  } catch (e) {
    if (mine === generation) files.set(id, { loading: false, state: state?.state, error: message(e) });
  }
}
function conversionOf(id: string) {
  let conversion = conversions.get(id);
  if (!conversion) {
    conversion = { status: null, checking: false, statusError: "", phase: "idle", startedAt: 0, doneAt: {}, baseline: null, error: "" };
    conversions.set(id, conversion);
  }
  return conversions.get(id)!;
}
async function checkStatus(id: string) {
  const conversion = conversionOf(id);
  const mine = generation;
  conversion.checking = true;
  conversion.statusError = "";
  try {
    const status = (await props.request("bundle-sdf-status", { bundleId: Number(id) })) as SdfConversionStatus;
    if (mine === generation) conversion.status = status;
  } catch (e) {
    if (mine === generation) (conversion.status = null), (conversion.statusError = message(e));
  } finally {
    conversion.checking = false;
  }
}
/** The side panel follows the selection: components, and the SDF archive of created bundles. */
let selectTimer: ReturnType<typeof setTimeout> | undefined;
watch([selectedId, view], ([id, state]) => {
  clearTimeout(selectTimer);
  if (!id) return;
  const bundle = bundles.value.find((b) => b.bundleId === id);
  selectTimer = setTimeout(
    () => {
      void loadComponents(id);
      if (bundle?.type === "created") {
        void loadFile(id);
        if (state !== "list" && !conversions.get(id)?.status && !conversions.get(id)?.checking) void checkStatus(id);
      }
    },
    state === "list" ? 160 : 0,
  );
});

/* ---------- Conversion history (saved with the app) ---------- */
function readHistory(): Record<string, ConversionRecord[]> {
  try {
    const saved = JSON.parse(props.block.value)?.bundleConversions;
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}
const history = ref(readHistory());
const historyKey = (id: string) => `${accountOf(props.environment)}:${id}`;
function record(id: string, entry: ConversionRecord) {
  const all = readHistory();
  all[historyKey(id)] = [entry, ...(all[historyKey(id)] ?? [])].slice(0, 5);
  let state: Record<string, unknown> = {};
  try {
    state = JSON.parse(props.block.value) || {};
  } catch {
    /* New workspace. */
  }
  props.block.value = JSON.stringify({ ...state, bundleConversions: all });
  history.value = all;
}
const currentHistory = computed(() => (current.value ? (history.value[historyKey(current.value.bundleId)] ?? []) : []));

/* ---------- Convert to SDF Project ---------- */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watching = computed(() => [...conversions.values()].some((c) => ["snapshot", "starting", "watching"].includes(c.phase)));
function stopWatch(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
}
function stopAllWatches() {
  for (const id of [...timers.keys()]) stopWatch(id);
}
async function convert(id: string) {
  const conversion = conversionOf(id);
  if (!conversion.status?.canConvert || ["snapshot", "starting", "watching"].includes(conversion.phase)) return;
  const mine = generation;
  Object.assign(conversion, { phase: "snapshot", startedAt: Date.now(), doneAt: {}, baseline: null, error: "" });
  try {
    // Snapshot the result file first: completion is the file appearing or its
    // lastModified moving past this value, both read from NetSuite.
    conversion.baseline = (await props.request("bundle-sdf-file", { bundleId: Number(id) })) as SdfFileState;
    conversion.doneAt.snapshot = Date.now();
    conversion.phase = "starting";
    await props.request("bundle-sdf-convert", { bundleId: Number(id) });
    if (mine !== generation) return;
    conversion.doneAt.started = Date.now();
    conversion.status = { ...conversion.status, disabled: true, canConvert: false, inProgress: true };
    conversion.phase = "watching";
    timers.set(id, setTimeout(() => void poll(id, mine), SDF_POLL_MS));
  } catch (e) {
    if (mine !== generation) return;
    conversion.phase = "failed";
    conversion.error = message(e);
    record(id, { at: Date.now(), outcome: "failed", ms: Date.now() - conversion.startedAt, message: conversion.error });
  }
}
async function poll(id: string, mine: number) {
  const conversion = conversions.get(id);
  if (!conversion || conversion.phase !== "watching" || mine !== generation) return;
  try {
    const state = (await props.request("bundle-sdf-file", { bundleId: Number(id) })) as SdfFileState;
    if (conversion.phase !== "watching" || mine !== generation) return;
    const result = conversionFinished(conversion.baseline ?? { ...state, exists: false, lastModified: null }, state);
    if (result.done) {
      stopWatch(id);
      conversion.phase = "done";
      conversion.doneAt.ready = Date.now();
      files.set(id, { loading: false, state });
      record(id, { at: Date.now(), outcome: result.created ? "created" : "updated", ms: Date.now() - conversion.startedAt });
      void checkStatus(id);
      return;
    }
  } catch {
    // A failed read is retried on the next poll until the deadline.
  }
  if (conversion.phase !== "watching" || mine !== generation) return;
  if (Date.now() - conversion.startedAt >= SDF_WATCH_MS) {
    stopWatch(id);
    conversion.phase = "timeout";
    record(id, { at: Date.now(), outcome: "timeout", ms: Date.now() - conversion.startedAt });
    return;
  }
  timers.set(id, setTimeout(() => void poll(id, mine), SDF_POLL_MS));
}
function stopWatching(id: string) {
  const conversion = conversions.get(id);
  if (!conversion || conversion.phase !== "watching") return;
  stopWatch(id);
  conversion.phase = "stopped";
  record(id, { at: Date.now(), outcome: "stopped", ms: Date.now() - conversion.startedAt });
  void checkStatus(id);
}
// The step clock ticks only while a conversion is watched and the view shows.
let ticker: ReturnType<typeof setInterval> | undefined;
watch(
  [watching, active],
  ([on, shown]) => {
    clearInterval(ticker);
    ticker = undefined;
    if (on && shown) ticker = setInterval(() => (now.value = Date.now()), 1000);
  },
  { immediate: true },
);

/* ---------- Compare with another environment ---------- */
const compareKey = (target: string, id: string) => `${target}|${id}`;
const currentCompare = computed(() =>
  compareTarget.value && current.value ? compares.get(compareKey(compareTarget.value, current.value.bundleId)) : undefined,
);
async function compare(target: string, force = false) {
  compareTarget.value = target;
  const bundle = current.value;
  if (!target || !bundle) return;
  const list = components.get(bundle.bundleId)?.list;
  if (!list) return;
  const key = compareKey(target, bundle.bundleId);
  if (!force && compares.get(key)?.found) return;
  const objectIds = lookupIds(list).slice(0, 1000);
  compares.set(key, { loading: true });
  try {
    const answer = await props.requestFor(target, "bundle-lookup", { objectIds });
    compares.set(key, { loading: false, found: answer.found ?? {}, unchecked: answer.unchecked ?? [] });
  } catch (e) {
    compares.set(key, { loading: false, error: message(e) });
  }
}
// Compare follows the opened bundle once its components are in.
watch([() => currentComponents.value?.list, () => view.value], ([list, state]) => {
  if (list && state === "bundle" && compareTarget.value) void compare(compareTarget.value);
});
watch(
  () => props.environments.map((e) => e.value).join("\n"),
  () => {
    if (compareTarget.value && !props.environments.some((e) => e.value === compareTarget.value)) compareTarget.value = "";
  },
);

/* ---------- Actions ---------- */
function flash(text: string) {
  notice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = ""), 2200);
}
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
async function copy(text: string, what: string) {
  try {
    await copyText(text);
    flash(`${what} copied`);
  } catch (e) {
    error.value = message(e);
  }
}
function select(id: string) {
  selectedId.value = id;
}
function openBundle(id = selectedId.value) {
  if (!bundles.value.some((b) => b.bundleId === id)) return;
  selectedId.value = id;
  view.value = "bundle";
  void nextTick(() => root.value?.querySelector<HTMLElement>(".bn-crows")?.focus({ preventScroll: true }));
}
const canOpenSdf = (id: string) => {
  const bundle = bundles.value.find((b) => b.bundleId === id);
  const conversion = conversions.get(id);
  return (
    bundle?.type === "created" &&
    !!files.get(id)?.state?.exists &&
    !(conversion && (["snapshot", "starting", "watching"].includes(conversion.phase) || conversion.status?.inProgress))
  );
};
function openSdf(id = selectedId.value) {
  if (!canOpenSdf(id)) return;
  selectedId.value = id;
  view.value = "sdf";
}
function back() {
  view.value = view.value === "sdf" ? "bundle" : "list";
  void nextTick(() => {
    const target = view.value === "list" ? root.value?.querySelector<HTMLElement>(".bn-rows") : root.value?.querySelector<HTMLElement>(".bn-crows");
    target?.focus({ preventScroll: true });
    root.value?.querySelector('.bn-r[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });
}
function refresh() {
  if (view.value === "sdf") return sdfProject.value?.reload();
  const id = selectedId.value;
  if (view.value === "bundle" && id) {
    void loadComponents(id, true);
    if (current.value?.type === "created") {
      void loadFile(id, true);
      if (!["snapshot", "starting", "watching"].includes(conversions.get(id)?.phase ?? "")) void checkStatus(id);
    }
    if (compareTarget.value) void compare(compareTarget.value, true);
    return;
  }
  void load();
}
function sortBy(key: BundleSortKey) {
  if (sortKey.value === key) descending.value = !descending.value;
  else (sortKey.value = key), (descending.value = false);
}
function toggleType(type: BundleType) {
  types.value = types.value.includes(type) ? types.value.filter((t) => t !== type) : [...types.value, type];
}
function exportCsv() {
  const url = URL.createObjectURL(new Blob([bundlesCsv(visible.value)], { type: "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `bundles_${accountOf(props.environment) || "netsuite"}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
async function openScript(scriptid: string) {
  try {
    const answer = await props.request("bundle-lookup", { objectIds: [scriptid] });
    const found = answer.found?.[scriptid.toLowerCase()];
    if (!found?.id) throw Error(`${scriptid} is not in this account.`);
    emit("open-script", { id: Number(found.id), scriptid });
  } catch (e) {
    error.value = message(e);
  }
}
function move(step: number) {
  const list = visible.value;
  if (!list.length) return;
  const index = list.findIndex((b) => b.bundleId === selectedId.value);
  const next = list[Math.max(0, Math.min(list.length - 1, index < 0 ? 0 : index + step))]!;
  selectedId.value = next.bundleId;
  void nextTick(() => root.value?.querySelector('.bn-r[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea, [contenteditable='true'], .cm-editor");
  if (event.defaultPrevented) return;
  if (event.key === "Escape" && view.value !== "list" && !typing) {
    event.preventDefault();
    back();
    return;
  }
  if (view.value !== "list") return;
  if (event.key === "/" && !typing) {
    event.preventDefault();
    searchField.value?.focus();
    return;
  }
  if (typing) {
    if (event.key === "Escape" && search.value) (search.value = ""), event.preventDefault();
    else if (event.key === "ArrowDown") event.preventDefault(), root.value?.querySelector<HTMLElement>(".bn-rows")?.focus();
    else if (event.key === "Enter") event.preventDefault(), openBundle();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c" && current.value && !getSelection()?.toString()) {
      event.preventDefault();
      void copy(current.value.bundleId, "Bundle ID");
    }
    return;
  }
  const k = event.key.toLowerCase();
  if (event.key === "ArrowDown" || event.key === "ArrowUp") event.preventDefault(), move(event.key === "ArrowDown" ? 1 : -1);
  else if (event.key === "Enter") event.preventDefault(), openBundle();
  else if (k === "i") event.preventDefault(), toggleType("installed");
  else if (k === "c") event.preventDefault(), toggleType("created");
  else if (k === "o") event.preventDefault(), openSdf();
}
watch(
  [() => props.initialBundle, bundles],
  ([id, list]) => {
    if (!id || !list.length) return;
    if (list.some((b) => b.bundleId === id)) {
      search.value = "";
      types.value = [];
      selectedId.value = id;
      view.value = "list";
      void nextTick(() => root.value?.querySelector('.bn-r[aria-selected="true"]')?.scrollIntoView({ block: "center" }));
    }
    emit("opened-initial");
  },
);
// Last, so everything it resets exists: a new environment starts clean.
watch(
  () => props.environment,
  () => {
    stopAllWatches();
    components.clear();
    files.clear();
    conversions.clear();
    compares.clear();
    compareTarget.value = "";
    bundles.value = [];
    selectedId.value = "";
    view.value = "list";
    history.value = readHistory();
    if (props.environment) void load();
  },
  { immediate: true },
);
onActivated(() => (active.value = true));
onDeactivated(() => (active.value = false));
onBeforeUnmount(() => {
  stopAllWatches();
  clearInterval(ticker);
  clearTimeout(selectTimer);
  clearTimeout(noticeTimer);
});
</script>

<template>
  <section ref="root" class="ns-bundles" :class="view" aria-label="Bundles" @keydown="key">
    <header class="bn-bar">
      <template v-if="view === 'list'">
        <strong class="bn-title">Bundles</strong>
        <label class="bn-search">
          <Icon name="search" :size="13" />
          <input ref="searchField" v-model="search" placeholder="Search bundles…" aria-label="Search bundles" spellcheck="false" />
          <kbd v-if="!search">/</kbd>
          <button v-else type="button" class="bn-x" aria-label="Clear search" @click="search = ''"><Icon name="close" :size="11" /></button>
        </label>
        <div class="bn-types" role="group" aria-label="Bundle types">
          <button type="button" class="bn-type" :aria-pressed="types.includes('installed')" title="Installed bundles · I" @click="toggleType('installed')">
            <i class="bn-dot installed" />Installed<b>{{ counts.installed }}</b>
          </button>
          <button type="button" class="bn-type" :aria-pressed="types.includes('created')" title="Created bundles · C" @click="toggleType('created')">
            <i class="bn-dot created" />Created<b>{{ counts.created }}</b>
          </button>
        </div>
        <span class="bn-sp" />
        <span v-if="notice" class="bn-notice" role="status">{{ notice }}</span>
        <button type="button" class="bn-btn ghost" :disabled="!visible.length" title="Export the list as CSV" @click="exportCsv">
          <Icon name="download" :size="13" />CSV
        </button>
      </template>
      <template v-else>
        <button type="button" class="bn-icon" :title="view === 'sdf' ? 'Back to the bundle · Esc' : 'Back to bundles · Esc'" :aria-label="view === 'sdf' ? 'Back to the bundle' : 'Back to bundles'" @click="back">
          <Icon name="back" :size="14" />
        </button>
        <nav class="bn-crumb" aria-label="Location">
          <button type="button" class="bn-lnk" @click="view = 'list'">Bundles</button><span class="bn-sep">/</span>
          <template v-if="view === 'sdf'">
            <button type="button" class="bn-lnk" @click="view = 'bundle'">{{ current?.name }}</button><span class="bn-sep">/</span>
            <span class="bn-cur">SDF project</span>
          </template>
          <span v-else class="bn-cur">{{ current?.name }}</span>
        </nav>
        <span class="bn-sp" />
        <span v-if="notice" class="bn-notice" role="status">{{ notice }}</span>
      </template>
      <button type="button" class="bn-btn ghost" :disabled="loading" :title="view === 'sdf' ? 'Unpack the archive again' : view === 'bundle' ? 'Reload components' : 'Reload bundles'" @click="refresh">
        <Icon name="refresh" :size="13" />{{ view === "sdf" ? "Reload archive" : "Refresh" }}
      </button>
    </header>
    <p v-if="error" class="bn-error" role="alert">
      {{ error }}<button type="button" class="bn-x" aria-label="Dismiss" @click="error = ''"><Icon name="close" :size="11" /></button>
    </p>

    <!-- ── List ── -->
    <div v-if="view === 'list'" class="bn-view bn-v-list">
      <div class="bn-cols3">
        <section class="bn-tbl" aria-label="Bundle list">
          <div class="bn-cols bn-head" role="row">
            <button
              v-for="column in columns"
              :key="column.key"
              type="button"
              :class="{ sorted: sortKey === column.key }"
              :aria-sort="sortKey === column.key ? (descending ? 'descending' : 'ascending') : 'none'"
              @click="sortBy(column.key)"
            >
              {{ column.label }}{{ sortKey === column.key ? (descending ? " ↓" : " ↑") : "" }}
            </button>
          </div>
          <div class="bn-rows" tabindex="0" role="listbox" aria-label="Bundles" :aria-busy="loading">
            <div
              v-for="b in visible"
              :key="`${b.type}:${b.bundleId}`"
              class="bn-cols bn-r"
              role="option"
              :aria-selected="b.bundleId === selectedId"
              :aria-label="b.name"
              @click="select(b.bundleId)"
              @dblclick="openBundle(b.bundleId)"
            >
              <span class="bn-n" :title="b.name">{{ b.name }}</span>
              <span class="bn-tp"><i class="bn-dot" :class="b.type" />{{ b.type === "installed" ? "Installed" : "Created" }}</span>
              <span class="bn-mono">{{ b.bundleId }}</span>
              <span class="bn-mono">{{ b.version }}</span>
              <span class="bn-mono" :title="b.appId">{{ b.appId || "—" }}</span>
              <span class="bn-tp" :title="b.abstract">{{ b.abstract }}</span>
              <span class="bn-tp" :title="b.createdBy">{{ b.createdBy }}</span>
              <span class="bn-tp bn-num">{{ b.createdOn }}</span>
              <span class="bn-tp bn-num">{{ b.lastUpdate }}</span>
            </div>
            <p v-if="loading && !bundles.length" class="bn-note"><DnaLoader />Reading bundles…</p>
            <p v-else-if="!visible.length && bundles.length" class="bn-note">No bundle matches these filters.</p>
            <p v-else-if="!bundles.length && !error" class="bn-note">No bundles found.</p>
          </div>
        </section>
        <aside class="bn-side" aria-label="Selected bundle">
          <template v-if="current">
            <div class="bn-ih">
              <strong>{{ current.name }}</strong>
              <span class="bn-sub">{{ current.bundleId }} · v{{ current.version }} · <span class="bn-tag" :class="current.type"><i class="bn-dot" :class="current.type" />{{ current.type === "installed" ? "Installed" : "Created" }}</span></span>
              <div class="bn-ihacts">
                <button type="button" class="bn-btn" @click="openBundle()"><Icon name="archive" :size="13" />Open bundle <kbd>↵</kbd></button>
                <span class="bn-sp" />
                <button type="button" class="bn-icon" title="Copy bundle ID · Ctrl+C" aria-label="Copy bundle ID" @click="copy(current.bundleId, 'Bundle ID')"><Icon name="copy" :size="13" /></button>
              </div>
            </div>
            <div class="bn-sec">
              <dl>
                <dt>App ID</dt><dd class="m">{{ current.appId || "—" }}</dd>
                <dt>Created by</dt><dd>{{ current.createdBy || "—" }}</dd>
                <dt>Created on</dt><dd>{{ current.createdOn || "—" }}</dd>
                <dt>Last update</dt><dd>{{ current.lastUpdate || "—" }}</dd>
              </dl>
              <p v-if="current.abstract" class="bn-abs">{{ current.abstract }}</p>
            </div>
            <div class="bn-sec">
              <div class="bn-sh"><strong>Components</strong><span v-if="currentComponents?.list">{{ currentComponents.list.length }}</span></div>
              <p v-if="currentComponents?.error" class="bn-note bad">{{ currentComponents.error }}</p>
              <p v-else-if="!currentComponents?.list" class="bn-note"><DnaLoader />Reading components…</p>
              <p v-else-if="!categorySummary.length" class="bn-note">No components.</p>
              <div v-else class="bn-bars">
                <div v-for="c in categorySummary" :key="c.label" class="bn-bar-r">
                  <span class="bn-tp">{{ c.label }}</span><span class="c">{{ c.total }}</span><span class="bn-track"><i :style="{ width: `${Math.round(c.share * 100)}%` }" /></span>
                </div>
              </div>
            </div>
            <div v-if="current.type === 'created'" class="bn-sec">
              <div class="bn-sh"><strong>SDF project</strong></div>
              <p v-if="currentFile?.error" class="bn-note bad">{{ currentFile.error }}</p>
              <p v-else-if="!currentFile?.state" class="bn-note"><DnaLoader />Looking for the archive…</p>
              <template v-else-if="currentFile.state.exists">
                <div class="bn-line"><i class="bn-dot on" /><span class="bn-mono strong">{{ currentFile.state.fileName }}</span></div>
                <div class="bn-line faint">{{ formatBytes(currentFile.state.fileSize) }} · converted {{ currentFile.state.lastModified }}</div>
                <button type="button" class="bn-btn" :disabled="!canOpenSdf(current.bundleId)" @click="openSdf()"><Icon name="folder" :size="13" />Open SDF project <kbd>O</kbd></button>
              </template>
              <template v-else>
                <div class="bn-line faint">Not converted yet. Open the bundle to convert it to an SDF project.</div>
              </template>
            </div>
          </template>
          <p v-else class="bn-note">Select a bundle.</p>
        </aside>
      </div>
      <footer class="bn-foot">
        <kbd>/</kbd> search <kbd>↑</kbd><kbd>↓</kbd> move <kbd>↵</kbd> open bundle <kbd>I</kbd> installed <kbd>C</kbd> created <kbd>O</kbd> SDF project <kbd>Ctrl</kbd><kbd>C</kbd> copy ID
        <span class="bn-sp" />
        <span v-if="loading && bundles.length" class="bn-loading"><DnaLoader />Refreshing</span>
        <span>{{ visible.length === bundles.length ? `${bundles.length} bundles` : `${visible.length} of ${bundles.length} bundles` }} · {{ counts.installed }} installed · {{ counts.created }} created</span>
      </footer>
    </div>

    <NetSuiteBundleDetail
      v-else-if="view === 'bundle' && current"
      :bundle="current"
      :bundles="visible"
      :components="currentComponents"
      :file="currentFile"
      :conversion="currentConversion"
      :history="currentHistory"
      :now="now"
      :environments="environments"
      :compare-target="compareTarget"
      :compare="currentCompare"
      @select="openBundle"
      @convert="convert(current.bundleId)"
      @stop="stopWatching(current.bundleId)"
      @open-sdf="openSdf()"
      @compare="compare($event)"
      @open-script="openScript"
      @copy="copy($event, 'ID')"
    />
    <NetSuiteSdfProject
      v-else-if="view === 'sdf' && current"
      ref="sdfProject"
      :key="`${environment}:${current.bundleId}`"
      :bundle="current"
      :request="request"
      :components="currentComponents?.list"
      @notice="flash"
    />
  </section>
</template>

<style>
/* Shared by NetSuiteBundles, NetSuiteBundleDetail and NetSuiteSdfProject. */
.ns-bundles {
  --bn-strong: #273f50;
  --bn-text: #455968;
  --bn-muted: #5d7381;
  --bn-faint: #8296a2;
  --bn-accent: #6f8998;
  --bn-run: #365f78;
  --bn-link: #385d76;
  --bn-ok: #4f7d5f;
  --bn-warn: #b08a4a;
  --bn-fail: #a0624f;
  --bn-line: #e3eaee;
  --bn-border: #dbe5eb;
  --bn-pop: #d3dee5;
  --bn-chip: #e6eef3;
  --bn-select: #e4edf2;
  --bn-hover: #eef3f6;
  --bn-raised: #fbfcfd;
  --bn-mono: "Cascadia Code", Consolas, monospace;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: 44px auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  background: #f7f9fa;
  color: var(--bn-text);
  font-size: 12.5px;
  outline: none;
}
.ns-bundles button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: none;
  border: 0;
  padding: 0;
}
.ns-bundles button:disabled {
  cursor: default;
  opacity: 0.5;
}
.ns-bundles button:focus-visible,
.ns-bundles [tabindex]:focus-visible {
  outline: 2px solid var(--bn-accent);
  outline-offset: -2px;
  border-radius: 6px;
}
.ns-bundles kbd {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid #d6e0e6;
  border-bottom-width: 2px;
  border-radius: 4px;
  background: var(--bn-raised);
  font: 10.5px/1 var(--bn-mono);
  color: var(--bn-muted);
}
.ns-bundles .bn-sp {
  flex: 1;
}
.ns-bundles .bn-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid var(--bn-line);
  min-width: 0;
}
.ns-bundles .bn-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bn-strong);
  white-space: nowrap;
}
.ns-bundles .bn-search {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 250px;
  min-width: 120px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--bn-border);
  border-radius: 8px;
  background: var(--bn-raised);
  color: var(--bn-faint);
}
.ns-bundles .bn-search:focus-within {
  border-color: #7b97a7;
}
.ns-bundles .bn-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  font: inherit;
  color: var(--bn-strong);
}
.ns-bundles .bn-search input::placeholder {
  color: var(--bn-faint);
}
.ns-bundles .bn-types {
  display: flex;
  gap: 4px;
}
.ns-bundles .bn-type {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 11.5px;
  color: var(--bn-muted);
  border: 1px solid var(--bn-line) !important;
  white-space: nowrap;
}
.ns-bundles .bn-type[aria-pressed="true"] {
  background: var(--bn-select);
  border-color: transparent !important;
  color: var(--bn-strong);
}
.ns-bundles .bn-type b {
  font-weight: 500;
  color: var(--bn-faint);
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--bn-pop) !important;
  border-radius: 7px;
  background: var(--bn-raised) !important;
  font-size: 12px;
  white-space: nowrap;
}
.ns-bundles .bn-btn:hover:not(:disabled) {
  background: var(--bn-hover) !important;
}
.ns-bundles .bn-btn.ghost {
  border-color: transparent !important;
  background: transparent !important;
}
.ns-bundles .bn-btn.ghost:hover:not(:disabled) {
  background: var(--bn-hover) !important;
}
.ns-bundles .bn-btn.primary {
  background: var(--bn-run) !important;
  border-color: var(--bn-run) !important;
  color: #fff;
}
.ns-bundles .bn-btn.primary:hover:not(:disabled) {
  background: #2f546b !important;
}
.ns-bundles .bn-btn[aria-pressed="true"] {
  background: var(--bn-select) !important;
  border-color: transparent !important;
  color: var(--bn-strong);
}
.ns-bundles .bn-icon {
  width: 24px;
  height: 24px;
  display: inline-grid;
  place-items: center;
  flex: none;
  border-radius: 6px;
  color: var(--bn-accent);
}
.ns-bundles .bn-icon:hover:not(:disabled) {
  background: var(--bn-hover);
}
.ns-bundles .bn-x {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--bn-faint);
}
.ns-bundles .bn-x:hover {
  background: var(--bn-hover);
}
.ns-bundles .bn-crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
}
.ns-bundles .bn-crumb .bn-sep {
  color: #b3c2cb;
}
.ns-bundles .bn-crumb .bn-cur {
  font-weight: 600;
  color: var(--bn-strong);
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-crumb .bn-lnk {
  color: var(--bn-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 260px;
}
.ns-bundles .bn-crumb .bn-lnk:hover {
  color: var(--bn-strong);
}
.ns-bundles .bn-notice {
  font-size: 11.5px;
  color: var(--bn-ok);
  white-space: nowrap;
}
.ns-bundles .bn-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 6px 12px;
  border-bottom: 1px solid #f0e0da;
  background: #f8eeea;
  color: var(--bn-fail);
}
.ns-bundles .bn-error .bn-x {
  margin-left: auto;
}
.ns-bundles .bn-error {
  grid-row: 2;
}
.ns-bundles > .bn-view {
  grid-row: 3;
}
.ns-bundles .bn-view {
  display: grid;
  grid-template-rows: minmax(0, 1fr) 30px;
  grid-template-columns: minmax(0, 1fr);
  min-height: 0;
}
.ns-bundles .bn-cols3 {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  min-height: 0;
}
.ns-bundles .bn-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-top: 1px solid var(--bn-line);
  font-size: 11.5px;
  color: var(--bn-faint);
  white-space: nowrap;
  overflow: hidden;
}
.ns-bundles .bn-loading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--bn-run);
}
.ns-bundles .bn-note {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  color: var(--bn-faint);
}
.ns-bundles .bn-note.bad {
  color: var(--bn-fail);
}
/* list table */
.ns-bundles .bn-tbl {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  min-width: 0;
  border-right: 1px solid var(--bn-line);
}
.ns-bundles .bn-cols {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) 82px 60px 56px minmax(0, 1.1fr) minmax(0, 1.3fr) 96px 80px 80px;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
}
.ns-bundles .bn-head {
  height: 32px;
  background: #f1f5f7;
  border-bottom: 1px solid var(--bn-line);
}
.ns-bundles .bn-head button {
  text-align: left;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bn-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-head button.sorted {
  color: var(--bn-strong);
}
.ns-bundles .bn-rows {
  overflow: auto;
  outline: none;
}
.ns-bundles .bn-r {
  height: 38px;
  border-bottom: 1px solid #edf2f4;
  cursor: default;
}
.ns-bundles .bn-r:hover {
  background: var(--bn-hover);
}
.ns-bundles .bn-r[aria-selected="true"] {
  background: var(--bn-select);
}
.ns-bundles .bn-n {
  font-weight: 500;
  color: var(--bn-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-mono {
  font: 11.5px var(--bn-mono);
  color: var(--bn-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-mono.strong {
  color: var(--bn-strong);
}
.ns-bundles .bn-tp {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  color: var(--bn-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-tp:not(:has(i)) {
  display: block;
}
.ns-bundles .bn-num {
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: #c5d1d8;
}
.ns-bundles .bn-dot.installed {
  background: var(--bn-accent);
}
.ns-bundles .bn-dot.created,
.ns-bundles .bn-dot.on {
  background: var(--bn-ok);
}
.ns-bundles .bn-dot.warn {
  background: var(--bn-warn);
}
.ns-bundles .bn-dot.fail {
  background: var(--bn-fail);
}
.ns-bundles .bn-dot.hollow {
  background: transparent;
  border: 1.5px solid var(--bn-warn);
}
.ns-bundles .bn-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font: 11px "Inter Variable", Inter, "Segoe UI", system-ui, sans-serif;
  white-space: nowrap;
  background: var(--bn-chip);
  color: var(--bn-link);
}
.ns-bundles .bn-tag.created {
  background: #e6efe9;
  color: var(--bn-ok);
}
.ns-bundles .bn-tag.generated {
  background: #f3ecdf;
  color: #8a6a33;
  height: 18px;
  font-size: 10.5px;
}
/* side panels */
.ns-bundles .bn-side {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: auto;
}
.ns-bundles .bn-ih {
  display: grid;
  gap: 2px;
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--bn-line);
}
.ns-bundles .bn-ih strong {
  font-size: 13.5px;
  color: var(--bn-strong);
  overflow-wrap: anywhere;
}
.ns-bundles .bn-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font: 11px var(--bn-mono);
  color: var(--bn-faint);
  white-space: nowrap;
  overflow: hidden;
}
.ns-bundles .bn-ihacts {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
}
.ns-bundles .bn-sec {
  padding: 10px 12px;
  border-bottom: 1px solid var(--bn-line);
}
.ns-bundles .bn-sec:last-child {
  border-bottom: 0;
}
.ns-bundles .bn-sh {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 12px;
}
.ns-bundles .bn-sh strong {
  color: var(--bn-strong);
  font-weight: 600;
}
.ns-bundles .bn-sh > span {
  color: var(--bn-faint);
  font-size: 11.5px;
}
.ns-bundles dl {
  display: grid;
  grid-template-columns: 86px minmax(0, 1fr);
  gap: 3px 10px;
  margin: 0;
  font-size: 12px;
}
.ns-bundles dt {
  color: var(--bn-faint);
}
.ns-bundles dd {
  margin: 0;
  color: var(--bn-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles dd.m {
  font: 11.5px var(--bn-mono);
  color: var(--bn-text);
}
.ns-bundles .bn-abs {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bn-muted);
  max-width: 64ch;
}
.ns-bundles .bn-bars {
  display: grid;
  gap: 2px;
}
.ns-bundles .bn-bar-r {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px 70px;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 12px;
}
.ns-bundles .bn-bar-r .c {
  text-align: right;
  color: var(--bn-strong);
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-track {
  height: 4px;
  border-radius: 3px;
  background: #e1e9ee;
  overflow: hidden;
}
.ns-bundles .bn-track i {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: #a9bcc7;
}
.ns-bundles .bn-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}
.ns-bundles .bn-line.faint {
  margin: 2px 0 8px 15px;
  color: var(--bn-faint);
  font-size: 11.5px;
}
.ns-bundles .bn-line:not(:has(.bn-dot)).faint {
  margin-left: 0;
}
.ns-bundles .bn-running {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  background: #e1ebf1;
  color: var(--bn-run);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ns-bundles .bn-fs {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--bn-border);
  border-radius: 7px;
  background: var(--bn-raised);
  color: var(--bn-faint);
}
.ns-bundles .bn-fs:focus-within {
  border-color: #7b97a7;
}
.ns-bundles .bn-fs input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  font: inherit;
  font-size: 12px;
  color: var(--bn-strong);
}
.ns-bundles .bn-fs input::placeholder {
  color: var(--bn-faint);
}
.ns-bundles .bn-pop {
  position: absolute;
  z-index: 20;
  padding: 6px;
  border: 1px solid var(--bn-pop);
  border-radius: 10px;
  background: var(--bn-raised);
  box-shadow: 0 1px 2px #263f5514, 0 12px 30px #263f5526;
}
.ns-bundles .bn-pop-label {
  padding: 4px 6px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #7a8f9b;
}
.ns-bundles .bn-pop-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 28px;
  padding: 0 6px !important;
  border-radius: 6px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-pop-item:hover,
.ns-bundles .bn-pop-item[aria-selected="true"] {
  background: var(--bn-select) !important;
}
@media (prefers-reduced-motion: reduce) {
  .ns-bundles .bn-tick path {
    animation: none !important;
  }
}
</style>
