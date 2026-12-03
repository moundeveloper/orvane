<script setup lang="ts">
// NetSuite Records: the port of Magic NetSuite's RecordsView and
// RecordDetailView (UI Maker "NetSuite records and page widget" → Records).
// Record types on the left (watched and recent first), the records of the
// chosen type in the middle, the selected record's fields, sublists, system
// notes and scripts beside them.
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import type { Block } from "../model";
import { copyText, message, typeLabel, type Row } from "../netsuiteScripts";
import {
  emptyValue,
  firstWorking,
  formatAmount,
  groupFields,
  isTransactionType,
  loadRecordTypes,
  rowLabel,
  rowMeta,
  searchQueries,
  shortDate,
  valueText,
  type RecordDetail,
  type RecordField,
  type RecordType,
} from "../netsuiteRecords";
import "./netsuiteRecords.css";

defineOptions({ name: "NetSuiteRecords" });
const props = defineProps<{
  block: Block;
  environment: string;
  request: (op: string, args?: Record<string, unknown>) => Promise<Row>;
  openPage: (url: string, background?: boolean) => Promise<void>;
  /** A record type (and record) to show, e.g. from Custom records or the page widget. */
  initial?: { type: string; id?: number; name?: string };
}>();
const emit = defineEmits<{
  "open-script": [script: { id: number; scriptid: string }];
  "open-query": [sql: string];
  "opened-initial": [];
}>();

const root = ref<HTMLElement>();
const typeField = ref<HTMLInputElement>();
const searchField = ref<HTMLInputElement>();
const detailFilterField = ref<HTMLInputElement>();
const error = ref(""),
  notice = ref("");
function say(text: string) {
  notice.value = text;
  setTimeout(() => notice.value === text && (notice.value = ""), 2200);
}

/* ---------- Saved per environment: recent types and watched records ---------- */
type Watched = { type: string; id: number; label: string; seen: string };
type Saved = { recent: string[]; watched: Watched[] };
function readSaved(): Saved {
  try {
    const all = JSON.parse(props.block.value)?.records?.[props.environment];
    return {
      recent: Array.isArray(all?.recent) ? all.recent.filter((x: unknown) => typeof x === "string").slice(0, 8) : [],
      watched: Array.isArray(all?.watched)
        ? all.watched.filter((w: Watched) => w && typeof w.type === "string" && Number.isSafeInteger(w.id)).slice(0, 30)
        : [],
    };
  } catch {
    return { recent: [], watched: [] };
  }
}
const saved = ref<Saved>(readSaved());
function writeSaved() {
  let state: Record<string, any> = {};
  try {
    state = JSON.parse(props.block.value) || {};
  } catch {
    /* New workspace. */
  }
  props.block.value = JSON.stringify({ ...state, records: { ...(state.records ?? {}), [props.environment]: saved.value } });
}
const changed = ref(new Set<string>());
const watchKey = (type: string, id: number) => `${type}:${id}`;

/* ---------- Record types ---------- */
const types = shallowRef<RecordType[]>([]),
  typesLoading = ref(false),
  typeFilter = ref(""),
  type = ref("");
const currentType = computed(() => types.value.find((t) => t.id === type.value) ?? (type.value ? { id: type.value, name: type.value, custom: false } : null));
const typeName = (id: string) => types.value.find((t) => t.id === id)?.name ?? id;
const filteredTypes = computed(() => {
  const needle = typeFilter.value.trim().toLowerCase();
  return needle ? types.value.filter((t) => `${t.name} ${t.id}`.toLowerCase().includes(needle)) : types.value;
});
async function loadTypes() {
  typesLoading.value = true;
  try {
    types.value = await loadRecordTypes(props.environment, props.request);
  } catch (e) {
    error.value = message(e);
  } finally {
    typesLoading.value = false;
  }
}
function chooseType(id: string) {
  if (type.value === id) return;
  type.value = id;
  saved.value.recent = [id, ...saved.value.recent.filter((x) => x !== id)].slice(0, 8);
  writeSaved();
}

/* ---------- Records of the type ---------- */
const query = ref(""),
  records = ref<Row[]>([]),
  total = ref(0),
  page = ref(0),
  recordsLoading = ref(false),
  source = ref(""),
  selectedId = ref<number | null>(null);
let recordsGeneration = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
/** The search last sent, so a typed change does not repeat one already run. */
let loaded = "";
async function loadRecords(keep = false) {
  const t = type.value;
  if (!t) return;
  loaded = `${t}|${query.value}|${page.value}`;
  const mine = ++recordsGeneration;
  recordsLoading.value = true;
  try {
    const { sql, page: data } = await firstWorking(props.request, searchQueries(t, query.value), page.value * 100);
    if (mine !== recordsGeneration) return;
    records.value = (data.rows ?? []) as Row[];
    total.value = Number(data.totalCount ?? records.value.length);
    source.value = sql;
    if (!keep || !records.value.some((r) => Number(r.id) === selectedId.value)) selectedId.value = records.value[0] ? Number(records.value[0].id) : null;
  } catch (e) {
    if (mine !== recordsGeneration) return;
    records.value = [];
    total.value = 0;
    selectedId.value = null;
    error.value = `${typeName(t)}: ${message(e)}`;
  } finally {
    if (mine === recordsGeneration) recordsLoading.value = false;
  }
}
watch(type, () => {
  page.value = 0;
  query.value = "";
  records.value = [];
  error.value = "";
  void loadRecords();
});
watch(query, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (loaded === `${type.value}|${query.value}|0`) return;
    page.value = 0;
    void loadRecords(true);
  }, 300);
});
const pages = computed(() => Math.max(1, Math.ceil(total.value / 100)));
function go(next: number) {
  if (next < 0 || next >= pages.value) return;
  page.value = next;
  void loadRecords();
}
const statusClass = (status: unknown) => {
  const text = String(status ?? "").toLowerCase();
  return /paid|closed|billed|fulfilled|approved|deposited|applied/.test(text) ? "ok" : /open|pending/.test(text) ? "open" : "";
};
const statusText = (status: unknown) => String(status ?? "").replace(/^[^:]*:\s*/, "");

/* ---------- Detail ---------- */
type Tab = "fields" | "sublists" | "notes" | "scripts";
const detail = shallowRef<RecordDetail | null>(null),
  detailLoading = ref(false),
  detailError = ref(""),
  tab = ref<Tab>("fields"),
  detailFilter = ref(""),
  hideEmpty = ref(true),
  readAt = ref(0);
let detailGeneration = 0;
let detailTimer: ReturnType<typeof setTimeout> | undefined;
const selectedRow = computed(() => records.value.find((r) => Number(r.id) === selectedId.value) ?? null);
const watching = computed(() => !!detail.value && saved.value.watched.some((w) => w.type === detail.value!.kind && w.id === detail.value!.id));
watch([selectedId, type], () => {
  clearTimeout(detailTimer);
  const id = selectedId.value,
    t = type.value;
  if (!id || !t) {
    detail.value = null;
    return;
  }
  if (detail.value && (detail.value.id !== id || detail.value.kind !== t)) detail.value = null;
  detailError.value = "";
  // ↑/↓ through the list does not load every record it passes.
  detailTimer = setTimeout(() => void loadDetail(t, id), 250);
});
async function loadDetail(t: string, id: number) {
  const mine = ++detailGeneration;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const data = (await props.request("record-detail", { kind: t, id })) as RecordDetail;
    if (mine !== detailGeneration) return;
    detail.value = data;
    readAt.value = Date.now();
    // A watched record you look at is seen again.
    const watched = saved.value.watched.find((w) => w.type === t && w.id === id);
    if (watched && data.notes?.[0]) {
      watched.seen = data.notes[0].at;
      changed.value.delete(watchKey(t, id));
      writeSaved();
    }
  } catch (e) {
    if (mine === detailGeneration) detailError.value = message(e);
  } finally {
    if (mine === detailGeneration) detailLoading.value = false;
  }
}
const matches = (f: RecordField) => {
  const needle = detailFilter.value.trim().toLowerCase();
  return !needle || `${f.label} ${f.id} ${valueText(f.value)} ${f.text ?? ""}`.toLowerCase().includes(needle);
};
/** Fields whose latest system note is within the last 7 days get a soft tint. */
const recentChanges = computed(() => {
  const map = new Map<string, { at: string; who: string }>();
  const week = Date.now() - 7 * 864e5;
  for (const note of detail.value?.notes ?? []) {
    const id = String(note.field ?? "").toLowerCase().replace(/^[a-z]+\./, "");
    if (!id || map.has(id)) continue;
    if (Date.parse(note.at.replace(" ", "T")) >= week) map.set(id, { at: note.at, who: note.who });
  }
  return map;
});
const fieldGroups = computed(() => {
  const list = (detail.value?.fields ?? []).filter((f) => (!hideEmpty.value || !emptyValue(f.value)) && matches(f));
  return groupFields(list.sort((a, b) => (a.label || a.id).localeCompare(b.label || b.id)));
});
const fieldCount = computed(() => (detail.value?.fields ?? []).filter((f) => !emptyValue(f.value)).length);
const sublists = computed(() => {
  const needle = detailFilter.value.trim().toLowerCase();
  return (detail.value?.sublists ?? []).map((s) => ({
    ...s,
    rows: needle
      ? s.rows.map((row, line) => ({ row, line })).filter(({ row }) => JSON.stringify(row).toLowerCase().includes(needle))
      : s.rows.map((row, line) => ({ row, line })),
  }));
});
const notes = computed(() => {
  const needle = detailFilter.value.trim().toLowerCase();
  const list = detail.value?.notes ?? [];
  return needle ? list.filter((n) => JSON.stringify(n).toLowerCase().includes(needle)) : list;
});
const cell = (value: [unknown, string | null] | undefined) => (value ? value[1] || valueText(value[0]) : "");
const title = computed(() => (selectedRow.value ? rowLabel(selectedRow.value) : detail.value ? `#${detail.value.id}` : ""));
const tabs = computed<{ id: Tab; label: string; count: number | string }[]>(() => [
  { id: "fields", label: "Fields", count: fieldCount.value },
  { id: "sublists", label: "Sublists", count: detail.value?.sublists.length ?? 0 },
  { id: "notes", label: "System notes", count: detail.value?.notes ? detail.value.notes.length : "—" },
  { id: "scripts", label: "Scripts", count: detail.value?.scripts.length ?? 0 },
]);

/* ---------- Actions ---------- */
async function openSelected(edit = false, background = false) {
  const t = type.value,
    id = selectedId.value;
  if (!t || !id) return;
  try {
    const url = !edit && detail.value?.id === id && detail.value.url
      ? detail.value.url
      : String(((await props.request("record-urls", { kind: t, ids: [id], edit })).urls as string[])[0]);
    await props.openPage(url, background);
  } catch (e) {
    error.value = message(e);
  }
}
function toggleWatch() {
  const d = detail.value;
  if (!d) return;
  const list = saved.value.watched;
  const at = list.findIndex((w) => w.type === d.kind && w.id === d.id);
  if (at >= 0) list.splice(at, 1);
  else list.unshift({ type: d.kind, id: d.id, label: title.value, seen: d.notes?.[0]?.at ?? "" });
  saved.value.watched = list.slice(0, 30);
  writeSaved();
  say(at >= 0 ? "No longer watched" : "Watching: shown at the top of the list");
}
async function copyJson() {
  const d = detail.value;
  if (!d) return;
  const body = Object.fromEntries(d.fields.filter((f) => !emptyValue(f.value)).map((f) => [f.id, f.text && f.text !== valueText(f.value) ? { value: f.value, text: f.text } : f.value]));
  const lists = Object.fromEntries(d.sublists.map((s) => [s.id, s.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, [value, text]]) => [k, text ? { value, text } : value])))]));
  try {
    await copyText(JSON.stringify({ type: d.kind, id: d.id, body, sublists: lists }, null, 2));
    say("Record copied as JSON");
  } catch (e) {
    error.value = message(e);
  }
}
function openQuery() {
  if (source.value) emit("open-query", source.value);
}
async function openWatched(w: Watched) {
  if (type.value !== w.type) {
    chooseType(w.type);
    await nextTick();
  }
  query.value = String(w.id);
  clearTimeout(searchTimer);
  page.value = 0;
  await loadRecords();
  selectedId.value = w.id;
}

/* ---------- Watched records: changed since you looked ---------- */
async function checkWatched() {
  const list = saved.value.watched;
  if (!list.length || !types.value.length) return;
  const byNoteType = new Map<number, Watched[]>();
  for (const w of list) {
    const t = types.value.find((x) => x.id === w.type);
    const noteType = t?.custom ? t.typeId : isTransactionType(w.type) ? -30 : ["customer", "vendor", "employee", "contact", "partner", "lead", "prospect"].includes(w.type) ? -9 : w.type.endsWith("item") ? -10 : undefined;
    if (noteType !== undefined) byNoteType.set(noteType, [...(byNoteType.get(noteType) ?? []), w]);
  }
  for (const [noteType, group] of byNoteType) {
    const sql = `SELECT recordid, TO_CHAR(MAX(date), 'YYYY-MM-DD HH24:MI:SS') AS at FROM systemnote WHERE recordtypeid = ${noteType} AND recordid IN (${group.map((w) => w.id).join(", ")}) GROUP BY recordid`;
    try {
      const data = await props.request("query", { sql, offset: 0 });
      for (const row of (data.rows ?? []) as Row[]) {
        const w = group.find((x) => x.id === Number(row.recordid));
        if (w && row.at && w.seen && String(row.at) > w.seen) changed.value.add(watchKey(w.type, w.id));
      }
      changed.value = new Set(changed.value);
    } catch {
      /* The dot is a hint; no dot when it cannot be checked. */
    }
  }
}

/* ---------- Keys ---------- */
function moveRecord(step: number) {
  const list = records.value;
  if (!list.length) return;
  const at = list.findIndex((r) => Number(r.id) === selectedId.value);
  selectedId.value = Number(list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + step))]!.id);
  void nextTick(() => root.value?.querySelector('.nr-rec[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function moveType(step: number) {
  const list = filteredTypes.value;
  if (!list.length) return;
  const at = list.findIndex((t) => t.id === type.value);
  chooseType(list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + step))]!.id);
  void nextTick(() => root.value?.querySelector('.nr-tl .nr-ty-row[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea, [contenteditable='true']");
  if (event.defaultPrevented) return;
  if (typing) {
    const input = target as HTMLInputElement;
    if (event.key === "Escape") {
      event.preventDefault();
      if (input.value) input.value = "", input.dispatchEvent(new Event("input"));
      else root.value?.querySelector<HTMLElement>(input === typeField.value ? ".nr-tl" : ".nr-recs .nr-rows")?.focus();
    } else if (input === typeField.value && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      moveType(event.key === "ArrowDown" ? 1 : -1);
    } else if (input === typeField.value && event.key === "Enter") {
      event.preventDefault();
      if (!currentType.value || !filteredTypes.value.some((t) => t.id === type.value)) filteredTypes.value[0] && chooseType(filteredTypes.value[0].id);
      searchField.value?.focus();
    } else if (input === searchField.value && event.key === "ArrowDown") {
      event.preventDefault();
      root.value?.querySelector<HTMLElement>(".nr-recs .nr-rows")?.focus();
    } else if (input === searchField.value && event.key === "Enter") {
      event.preventDefault();
      clearTimeout(searchTimer);
      page.value = 0;
      void loadRecords();
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "c") {
    event.preventDefault();
    void copyJson();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const k = event.key.toLowerCase();
  const inTypes = !!target?.closest(".nr-tl");
  if (event.key === "/") event.preventDefault(), searchField.value?.focus();
  else if (k === "t") event.preventDefault(), typeField.value?.focus();
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (inTypes) moveType(event.key === "ArrowDown" ? 1 : -1);
    else moveRecord(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "PageDown" || event.key === "PageUp") event.preventDefault(), go(page.value + (event.key === "PageDown" ? 1 : -1));
  else if (event.key === "Enter") event.preventDefault(), void openSelected(false, event.shiftKey);
  else if (k === "e") event.preventDefault(), void openSelected(true);
  else if (k === "w") event.preventDefault(), toggleWatch();
  else if (/^[1-4]$/.test(k)) event.preventDefault(), (tab.value = tabs.value[Number(k) - 1]!.id);
  else if (k === "f") event.preventDefault(), detailFilterField.value?.focus();
}

watch(
  () => props.environment,
  async () => {
    recordsGeneration++;
    detailGeneration++;
    types.value = [];
    records.value = [];
    detail.value = null;
    saved.value = readSaved();
    changed.value = new Set();
    type.value = "";
    if (!props.environment) return;
    await loadTypes();
    if (!props.initial) {
      const first = saved.value.recent[0] ?? (types.value.some((t) => t.id === "customer") ? "customer" : types.value[0]?.id);
      if (first) type.value = first;
    }
    void checkWatched();
  },
  { immediate: true },
);
watch(
  [() => props.initial, types],
  async ([initial, list]) => {
    if (!initial || !list.length) return;
    chooseType(initial.type.toLowerCase());
    await nextTick();
    if (initial.id) {
      query.value = String(initial.id);
      clearTimeout(searchTimer);
      page.value = 0;
      await loadRecords();
      selectedId.value = initial.id;
    }
    emit("opened-initial");
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  recordsGeneration++;
  detailGeneration++;
  clearTimeout(searchTimer);
  clearTimeout(detailTimer);
});
</script>

<template>
  <section ref="root" class="ns-rec ns-records" aria-label="Records" @keydown="key">
    <header class="nr-bar">
      <nav class="nr-crumb" aria-label="Location">
        <span class="nr-lnk">Records</span><template v-if="currentType"><span class="nr-sep">/</span><span class="nr-cur">{{ currentType.name }}</span></template>
      </nav>
      <span class="nr-sp" />
      <span v-if="notice" class="nr-notice" role="status">{{ notice }}</span>
      <button type="button" class="nr-btn ghost" :disabled="!source" title="Open this list's query in SuiteQL" @click="openQuery">
        <Icon name="search" :size="13" />Open as SuiteQL
      </button>
      <button type="button" class="nr-btn" :disabled="recordsLoading" title="Read the records again" @click="loadRecords(true); selectedId && type && loadDetail(type, selectedId)">
        <Icon name="refresh" :size="13" />Refresh
      </button>
    </header>
    <p v-if="error" class="nr-error" role="alert">
      {{ error }}<button type="button" aria-label="Dismiss" @click="error = ''"><Icon name="close" :size="11" /></button>
    </p>
    <div v-else />

    <div class="nr-main rc-main">
      <!-- Record types -->
      <aside class="nr-pane nr-types" aria-label="Record types">
        <label class="nr-filter">
          <Icon name="search" :size="12" />
          <input ref="typeField" v-model="typeFilter" placeholder="Record types" aria-label="Filter record types" spellcheck="false" />
          <kbd v-if="!typeFilter">T</kbd>
        </label>
        <div class="nr-tl" tabindex="0" role="listbox" aria-label="Record types">
          <template v-if="!typeFilter && saved.watched.length">
            <div class="nr-group">Watched</div>
            <button
              v-for="w in saved.watched"
              :key="watchKey(w.type, w.id)"
              type="button"
              class="nr-ty-row"
              role="option"
              :aria-selected="type === w.type && selectedId === w.id"
              :title="`${typeName(w.type)} #${w.id}`"
              @click="openWatched(w)"
            >
              <span>{{ w.label }}</span>
              <i v-if="changed.has(watchKey(w.type, w.id))" class="nr-changed" title="Changed since you looked" />
              <small v-else>{{ w.type }}</small>
            </button>
          </template>
          <template v-if="!typeFilter && saved.recent.length">
            <div class="nr-group">Recent</div>
            <button v-for="id in saved.recent" :key="`recent:${id}`" type="button" class="nr-ty-row" role="option" :aria-selected="type === id" @click="chooseType(id)">
              <span>{{ typeName(id) }}</span><small>{{ types.find((t) => t.id === id)?.custom ? "custom" : id }}</small>
            </button>
          </template>
          <div class="nr-group">{{ typeFilter ? "Matching" : "All types" }} · {{ filteredTypes.length }}</div>
          <p v-if="typesLoading && !types.length" class="nr-note"><DnaLoader />Reading record types…</p>
          <button
            v-for="t in filteredTypes"
            :key="t.id"
            type="button"
            class="nr-ty-row"
            role="option"
            :aria-selected="type === t.id"
            :title="t.id"
            @click="chooseType(t.id)"
          >
            <span>{{ t.name }}</span><small>{{ t.custom ? "custom" : t.id }}</small>
          </button>
        </div>
      </aside>

      <!-- Records -->
      <section class="nr-pane nr-recs" aria-label="Records of the type">
        <div class="nr-rh">
          <strong>{{ currentType?.name ?? "Records" }}</strong><span class="nr-sub">{{ type }}</span>
          <label class="nr-search">
            <Icon name="search" :size="13" />
            <input ref="searchField" v-model="query" placeholder="ID, name or number" aria-label="Search records" spellcheck="false" :disabled="!type" />
            <kbd v-if="!query">/</kbd>
          </label>
        </div>
        <div class="nr-cols nr-head rc-cols" role="row">
          <span>Record</span><span>Date</span><span>Status</span><span class="nr-num">Amount</span>
        </div>
        <div class="nr-rows" tabindex="0" role="listbox" aria-label="Records" :aria-busy="recordsLoading">
          <div
            v-for="r in records"
            :key="String(r.id)"
            class="nr-cols nr-r nr-rec rc-cols"
            role="option"
            :aria-selected="Number(r.id) === selectedId"
            :aria-label="rowLabel(r)"
            @click="selectedId = Number(r.id)"
            @dblclick="openSelected()"
          >
            <span class="nr-who"><b>{{ rowLabel(r) }}</b><span>{{ rowMeta(r) }}</span></span>
            <span class="nr-f">{{ shortDate(r.trandate ?? r.lastmodified) }}</span>
            <span><span v-if="r.status" class="nr-tag" :class="statusClass(r.status)" :title="String(r.status)">{{ statusText(r.status) }}</span></span>
            <span class="nr-num">{{ formatAmount(r) }}</span>
          </div>
          <p v-if="recordsLoading && !records.length" class="nr-note"><DnaLoader />Searching {{ currentType?.name ?? "records" }}…</p>
          <p v-else-if="type && !records.length && !error" class="nr-note">{{ query ? `No ${currentType?.name ?? "record"} matches “${query}”.` : "No records." }}</p>
          <p v-else-if="!type" class="nr-note">Choose a record type.</p>
        </div>
        <div class="nr-pager">
          <template v-if="total">{{ page * 100 + 1 }}–{{ page * 100 + records.length }} of {{ total.toLocaleString() }}</template>
          <span class="nr-sp" />
          <button type="button" class="nr-icon" aria-label="Previous page" title="Previous page · PgUp" :disabled="page <= 0" @click="go(page - 1)"><Icon name="back" :size="12" /></button>
          Page {{ page + 1 }} / {{ pages }}
          <button type="button" class="nr-icon" aria-label="Next page" title="Next page · PgDn" :disabled="page >= pages - 1" @click="go(page + 1)"><Icon name="right" :size="12" /></button>
        </div>
      </section>

      <!-- Detail -->
      <section class="nr-pane nr-det" aria-label="Record detail">
        <template v-if="selectedId">
          <div class="nr-dh">
            <strong>
              <span class="nr-n">{{ title }}</span>
              <span v-if="selectedRow?.status" class="nr-tag" :class="statusClass(selectedRow.status)">{{ statusText(selectedRow.status) }}</span>
              <DnaLoader v-if="detailLoading" />
            </strong>
            <span class="nr-sub">{{ type }} · #{{ selectedId }}{{ selectedRow?.entity ? ` · ${selectedRow.entity}` : "" }}</span>
            <div class="nr-acts">
              <button type="button" class="nr-btn primary" title="Open in a Browser tab · Enter (Shift+Enter in the background)" @click="openSelected()"><Icon name="external" :size="13" />Open <kbd>↵</kbd></button>
              <button type="button" class="nr-btn" title="Open in edit mode · E" @click="openSelected(true)"><Icon name="edit" :size="13" />Edit</button>
              <button type="button" class="nr-btn" :aria-pressed="watching" :disabled="!detail" title="Keep it at the top of the list, with a dot when it changes · W" @click="toggleWatch"><Icon name="eye" :size="13" />{{ watching ? "Watching" : "Watch" }}</button>
              <span class="nr-sp" />
              <button type="button" class="nr-icon" :disabled="!detail" aria-label="Copy as JSON" title="Copy as JSON · Ctrl+Shift+C" @click="copyJson"><Icon name="copy" :size="13" /></button>
            </div>
          </div>
          <div class="nr-tabs" role="tablist" aria-label="Record detail">
            <button v-for="(t, i) in tabs" :key="t.id" type="button" class="nr-tab" role="tab" :aria-selected="tab === t.id" :title="`${t.label} · ${i + 1}`" @click="tab = t.id">
              {{ t.label }} <b>{{ t.count }}</b>
            </button>
          </div>
          <div class="nr-ft">
            <label class="nr-filter">
              <Icon name="search" :size="12" />
              <input ref="detailFilterField" v-model="detailFilter" placeholder="Filter fields or values" aria-label="Filter fields or values" spellcheck="false" />
              <kbd v-if="!detailFilter">F</kbd>
            </label>
            <button v-if="tab === 'fields'" type="button" class="nr-tg" role="switch" :aria-checked="hideEmpty" @click="hideEmpty = !hideEmpty"><i />Hide empty</button>
          </div>
          <div class="nr-body">
            <p v-if="detailError" class="nr-error" role="alert">{{ detailError }}</p>
            <p v-else-if="!detail" class="nr-note"><DnaLoader />Reading every field and sublist…</p>
            <template v-else-if="tab === 'fields'">
              <template v-for="group in fieldGroups" :key="group.label">
                <div class="nr-sg">{{ group.label }} · {{ group.fields.length }}</div>
                <div
                  v-for="f in group.fields"
                  :key="f.id"
                  class="nr-fl"
                  :class="{ hot: recentChanges.has(f.id.toLowerCase()) }"
                  :title="recentChanges.has(f.id.toLowerCase()) ? `Changed ${recentChanges.get(f.id.toLowerCase())!.at} by ${recentChanges.get(f.id.toLowerCase())!.who}` : ''"
                >
                  <span class="nr-k"><b>{{ f.label || f.id }}</b><code>{{ f.id }}</code></span>
                  <span class="nr-v" :class="{ 'nr-empty': emptyValue(f.value) }">{{ emptyValue(f.value) ? "Empty" : f.text || valueText(f.value) }}<small v-if="f.text && f.text !== valueText(f.value)">{{ valueText(f.value) }}</small><small v-if="recentChanges.has(f.id.toLowerCase())">changed {{ recentChanges.get(f.id.toLowerCase())!.at.slice(5, 16) }} by {{ recentChanges.get(f.id.toLowerCase())!.who }}</small></span>
                </div>
              </template>
              <p v-if="!fieldGroups.length" class="nr-note">No field matches.</p>
            </template>
            <template v-else-if="tab === 'sublists'">
              <p v-if="!sublists.length" class="nr-note">This record has no sublist lines.</p>
              <template v-for="s in sublists" :key="s.id">
                <div class="nr-sg">{{ s.id }} · {{ s.lines }} line{{ s.lines === 1 ? "" : "s" }}{{ s.lines > 200 ? " (first 200)" : "" }}</div>
                <div class="nr-mini">
                  <table>
                    <thead><tr><th>#</th><th v-for="c in s.columns" :key="c.id" :title="c.id">{{ c.label || c.id }}</th></tr></thead>
                    <tbody>
                      <tr v-for="{ row, line } in s.rows" :key="line">
                        <td class="nr-ln">{{ line + 1 }}</td>
                        <td v-for="c in s.columns" :key="c.id" :title="valueText(row[c.id]?.[0])">{{ cell(row[c.id]) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </template>
            </template>
            <template v-else-if="tab === 'notes'">
              <p v-if="detail.notes === null" class="nr-note">System notes are not available for this record type or role.</p>
              <p v-else-if="!notes.length" class="nr-note">No system notes.</p>
              <div v-for="(n, i) in notes" :key="i" class="nr-note-row">
                <span class="nr-tm">{{ n.at }}</span>
                <span><b>{{ n.field || "Record" }}</b> · {{ n.who }}<span>{{ n.oldvalue ?? "" }}{{ n.oldvalue ? " → " : "" }}{{ n.newvalue ?? "" }}</span></span>
              </div>
            </template>
            <template v-else>
              <p v-if="!detail.scripts.length" class="nr-note">No script is deployed on {{ type }}.</p>
              <button
                v-for="s in detail.scripts"
                :key="String(s.primarykey)"
                type="button"
                class="nr-sr"
                :title="`Open ${s.name} in Scripts`"
                @click="emit('open-script', { id: Number(s.id), scriptid: String(s.scriptid) })"
              >
                <i class="nr-dot" :class="{ on: s.isdeployed === 'T' }" />
                <span><b>{{ s.name }}</b><span class="nr-m">{{ String(s.deployment).toLowerCase() }}</span></span>
                <span class="nr-tag">{{ typeLabel(s.scripttype) }}</span>
              </button>
            </template>
          </div>
        </template>
        <p v-else class="nr-note">Select a record.</p>
      </section>
    </div>
    <footer class="nr-foot">
      <kbd>T</kbd> types · <kbd>/</kbd> search · <kbd>↑</kbd><kbd>↓</kbd> record · <kbd>↵</kbd> open · <kbd>E</kbd> edit · <kbd>1</kbd>–<kbd>4</kbd> tabs · <kbd>W</kbd> watch
      <span class="nr-sp" /><template v-if="readAt && detail">Detail read {{ new Date(readAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }}</template>
    </footer>
  </section>
</template>

<style scoped>
.rc-main {
  grid-template-columns: 214px minmax(0, 1fr) minmax(360px, 470px);
}
.rc-cols {
  grid-template-columns: minmax(0, 1fr) 70px 96px 110px;
}
.nr-dh .nr-n {
  min-width: 0;
}
</style>
