<script setup lang="ts">
// NetSuite Custom records: the port of Magic NetSuite's CustomRecordsView
// (UI Maker "NetSuite records and page widget" → Custom records). The list of
// custom record types with record and field counts and the bundle each came
// from; the selected type's fields, the scripts deployed on it and its newest
// records beside it.
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import { copyText, message, typeLabel, type Row } from "../netsuiteScripts";
import {
  CUSTOM_RECORD_TYPES_SQL,
  countsSql,
  customRecordPages,
  fieldCountsSql,
  fieldsSql,
  firstWorking,
  loadBundles,
  newestSql,
  parseCustomRecordType,
  queryAll,
  shortDate,
  type CustomRecordType,
} from "../netsuiteRecords";
import "./netsuiteRecords.css";

defineOptions({ name: "NetSuiteCustomRecords" });
const props = defineProps<{
  environment: string;
  request: (op: string, args?: Record<string, unknown>) => Promise<Row>;
  openPage: (url: string, background?: boolean) => Promise<void>;
  /** A custom record type to select (scriptid), e.g. from the page widget. */
  initialType?: string;
}>();
const emit = defineEmits<{
  "open-records": [type: { id: string; name: string }];
  "open-script": [script: { id: number; scriptid: string }];
  "open-query": [sql: string];
  "opened-initial": [];
}>();

type SortKey = "name" | "scriptid" | "records" | "fields" | "owner" | "bundle" | "modified";
const root = ref<HTMLElement>();
const searchField = ref<HTMLInputElement>();
const fieldFilterField = ref<HTMLInputElement>();
const types = shallowRef<CustomRecordType[]>([]);
const loading = ref(false),
  error = ref(""),
  notice = ref(""),
  search = ref(""),
  mine = ref(false),
  withScripts = ref(false),
  fromBundles = ref(false),
  sortKey = ref<SortKey>("name"),
  descending = ref(false),
  selectedId = ref("");
const counts = ref(new Map<string, number | null>());
const fieldCounts = ref(new Map<number, number>());
const scripted = ref(new Map<string, number>());
const bundleNames = ref(new Map<string, string>());
const userId = ref<number | null>(null);
let generation = 0;

const columns: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "name", label: "Name" },
  { key: "scriptid", label: "Script ID" },
  { key: "records", label: "Records", numeric: true },
  { key: "fields", label: "Fields", numeric: true },
  { key: "owner", label: "Owner" },
  { key: "bundle", label: "Bundle" },
  { key: "modified", label: "Modified" },
];
const bundleOf = (t: CustomRecordType) => {
  const id = t.bundles[0];
  return id ? bundleNames.value.get(id) || `Bundle ${id}` : "";
};
const sortValue = (t: CustomRecordType, key: SortKey): string | number => {
  if (key === "records") return counts.value.get(t.scriptid) ?? -1;
  if (key === "fields") return fieldCounts.value.get(t.id) ?? 0;
  if (key === "bundle") return bundleOf(t).toLowerCase();
  if (key === "modified") return Date.parse(t.modified.replace(",", "")) || 0;
  return String(t[key] ?? "").toLowerCase();
};
const chipCounts = computed(() => ({
  mine: userId.value === null ? 0 : types.value.filter((t) => t.ownerId === userId.value).length,
  scripts: types.value.filter((t) => scripted.value.has(t.scriptid)).length,
  bundles: types.value.filter((t) => t.bundles.length).length,
}));
const visible = computed(() => {
  const needle = search.value.trim().toLowerCase();
  const list = types.value.filter(
    (t) =>
      (!needle || `${t.name} ${t.scriptid} ${t.owner} ${t.description} ${t.id}`.toLowerCase().includes(needle)) &&
      (!mine.value || (userId.value !== null && t.ownerId === userId.value)) &&
      (!withScripts.value || scripted.value.has(t.scriptid)) &&
      (!fromBundles.value || t.bundles.length > 0),
  );
  const key = sortKey.value,
    sign = descending.value ? -1 : 1;
  return [...list].sort((a, b) => {
    const x = sortValue(a, key),
      y = sortValue(b, key);
    return (x < y ? -1 : x > y ? 1 : 0) * sign || a.name.localeCompare(b.name);
  });
});
const current = computed(() => types.value.find((t) => t.scriptid === selectedId.value) ?? null);

function sortBy(key: SortKey) {
  if (sortKey.value === key) descending.value = !descending.value;
  else {
    sortKey.value = key;
    descending.value = key === "records" || key === "fields" || key === "modified";
  }
}
function say(text: string) {
  notice.value = text;
  setTimeout(() => notice.value === text && (notice.value = ""), 2200);
}
async function copy(value: string, what: string) {
  try {
    await copyText(value);
    say(`${what} copied`);
  } catch (e) {
    error.value = message(e);
  }
}

/* ---------- Reads ---------- */
async function load() {
  const mineGeneration = ++generation;
  loading.value = true;
  error.value = "";
  try {
    const rows = await queryAll(props.request, CUSTOM_RECORD_TYPES_SQL);
    if (mineGeneration !== generation) return;
    types.value = rows.map(parseCustomRecordType).filter((t) => t.scriptid);
    if (!types.value.some((t) => t.scriptid === selectedId.value)) selectedId.value = visible.value[0]?.scriptid ?? "";
  } catch (e) {
    if (mineGeneration === generation) error.value = message(e);
  } finally {
    if (mineGeneration === generation) loading.value = false;
  }
  if (mineGeneration !== generation) return;
  // Optional extras: the list works without them.
  void props.request("user").then((u) => mineGeneration === generation && (userId.value = Number(u.id) || null)).catch(() => {});
  void queryAll(props.request, fieldCountsSql)
    .then((rows) => mineGeneration === generation && (fieldCounts.value = new Map(rows.map((r) => [Number(r.recordtype), Number(r.c)]))))
    .catch(() => {});
  void props.request("record-deployments")
    .then((data) =>
      mineGeneration === generation &&
      (scripted.value = new Map(((data.recordTypes ?? []) as Row[]).filter((r) => /^customrecord/i.test(String(r.recordtype))).map((r) => [String(r.recordtype).toLowerCase(), Number(r.deployments)]))),
    )
    .catch(() => {});
  void loadBundles(props.environment, props.request)
    .then((list) => mineGeneration === generation && (bundleNames.value = new Map(list.map((b) => [b.bundleId, b.name]))))
    .catch(() => {});
  void countRecords(mineGeneration);
}
/** Record counts, 40 types a query; a type the role cannot read stays unknown. */
async function countRecords(mineGeneration: number) {
  const ids = visible.value.map((t) => t.scriptid);
  const one = async (chunk: string[]): Promise<void> => {
    if (mineGeneration !== generation || !chunk.length) return;
    try {
      const page = await props.request("query", { sql: countsSql(chunk), offset: 0 });
      if (mineGeneration !== generation) return;
      const next = new Map(counts.value);
      for (const row of (page.rows ?? []) as Row[]) next.set(String(row.t), Number(row.c));
      counts.value = next;
    } catch {
      if (chunk.length === 1) {
        const next = new Map(counts.value);
        next.set(chunk[0]!, null);
        counts.value = next;
        return;
      }
      const half = Math.ceil(chunk.length / 2);
      await one(chunk.slice(0, half));
      await one(chunk.slice(half));
    }
  };
  for (let i = 0; i < ids.length && mineGeneration === generation; i += 40) await one(ids.slice(i, i + 40));
}

/* ---------- Selected type ---------- */
type Field = { scriptid: string; name: string; type: string; source: string; mandatory: boolean; description: string };
const fields = ref<Field[]>([]),
  fieldFilter = ref(""),
  typeScripts = ref<Row[]>([]),
  newest = ref<Row[]>([]),
  detailLoading = ref(false);
const shownFields = computed(() => {
  const needle = fieldFilter.value.trim().toLowerCase();
  return needle
    ? fields.value.filter((f) => `${f.name} ${f.scriptid} ${f.type} ${f.source}`.toLowerCase().includes(needle))
    : fields.value;
});
let detailTimer: ReturnType<typeof setTimeout> | undefined;
let detailGeneration = 0;
watch(current, (type) => {
  clearTimeout(detailTimer);
  fields.value = [];
  typeScripts.value = [];
  newest.value = [];
  fieldFilter.value = "";
  if (!type) return;
  const mineDetail = ++detailGeneration;
  detailLoading.value = true;
  // A short wait so ↑/↓ through the list does not read every type it passes.
  detailTimer = setTimeout(async () => {
    const [f, s, n] = await Promise.allSettled([
      queryAll(props.request, fieldsSql(type.id), 1000),
      props.request("record-deployments", { recordType: type.scriptid }),
      firstWorking(props.request, newestSql(type.scriptid)),
    ]);
    if (mineDetail !== detailGeneration) return;
    detailLoading.value = false;
    if (f.status === "fulfilled")
      fields.value = f.value.map((r) => ({
        scriptid: String(r.scriptid ?? "").toLowerCase(),
        name: String(r.name ?? r.scriptid ?? ""),
        type: String(r.fieldvaluetype ?? ""),
        source: String(r.source ?? ""),
        mandatory: r.ismandatory === "T" || r.ismandatory === true,
        description: String(r.description ?? ""),
      }));
    if (s.status === "fulfilled") typeScripts.value = (s.value.rows ?? []) as Row[];
    if (n.status === "fulfilled") newest.value = ((n.value.page.rows ?? []) as Row[]).slice(0, 5);
  }, 160);
});

/* ---------- Actions ---------- */
async function open(kind: "list" | "create" | "edit", background = false) {
  const type = current.value;
  if (!type) return;
  try {
    await props.openPage(customRecordPages(props.environment, type.id)[kind], background);
  } catch (e) {
    error.value = message(e);
  }
}
async function openRecord(row: Row) {
  const type = current.value;
  if (!type) return;
  try {
    const data = await props.request("record-urls", { kind: type.scriptid, ids: [Number(row.id)] });
    await props.openPage(String((data.urls as string[])[0]));
  } catch (e) {
    error.value = message(e);
  }
}
function openQuery() {
  if (current.value) emit("open-query", `SELECT * FROM ${current.value.scriptid} ORDER BY id DESC`);
}
function openRecords() {
  if (current.value) emit("open-records", { id: current.value.scriptid, name: current.value.name });
}
function select(id: string) {
  selectedId.value = id;
}
function move(step: number) {
  const list = visible.value;
  if (!list.length) return;
  const at = list.findIndex((t) => t.scriptid === selectedId.value);
  selectedId.value = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + step))]!.scriptid;
  void nextTick(() => root.value?.querySelector('.nr-r[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea, [contenteditable='true']");
  if (event.defaultPrevented) return;
  if (typing) {
    if (event.key === "Escape") {
      event.preventDefault();
      const input = target as HTMLInputElement;
      if (input.value) input === searchField.value ? (search.value = "") : (fieldFilter.value = "");
      else root.value?.querySelector<HTMLElement>(".nr-rows")?.focus();
    } else if (event.key === "ArrowDown" && target === searchField.value) {
      event.preventDefault();
      root.value?.querySelector<HTMLElement>(".nr-rows")?.focus();
    } else if (event.key === "Enter" && target === searchField.value) {
      event.preventDefault();
      void open("list");
    }
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const k = event.key.toLowerCase();
  if (event.key === "/") event.preventDefault(), searchField.value?.focus();
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") event.preventDefault(), move(event.key === "ArrowDown" ? 1 : -1);
  else if (event.key === "Enter") event.preventDefault(), void open("list");
  else if (k === "n") event.preventDefault(), void open("create");
  else if (k === "e") event.preventDefault(), void open("edit");
  else if (k === "q") event.preventDefault(), openQuery();
  else if (k === "r") event.preventDefault(), openRecords();
  else if (k === "f") event.preventDefault(), fieldFilterField.value?.focus();
  else if (k === "c" && current.value) event.preventDefault(), void copy(current.value.scriptid, "Script ID");
}
watch(
  () => props.environment,
  () => {
    generation++;
    types.value = [];
    counts.value = new Map();
    fieldCounts.value = new Map();
    scripted.value = new Map();
    userId.value = null;
    selectedId.value = "";
    if (props.environment) void load();
  },
  { immediate: true },
);
watch(
  [() => props.initialType, types],
  ([id, list]) => {
    if (!id || !list.length) return;
    const match = list.find((t) => t.scriptid === id.toLowerCase());
    if (match) {
      search.value = "";
      mine.value = withScripts.value = fromBundles.value = false;
      selectedId.value = match.scriptid;
      void nextTick(() => root.value?.querySelector('.nr-r[aria-selected="true"]')?.scrollIntoView({ block: "center" }));
    }
    emit("opened-initial");
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  generation++;
  clearTimeout(detailTimer);
});
</script>

<template>
  <section ref="root" class="ns-rec ns-custom-records" aria-label="Custom records" @keydown="key">
    <header class="nr-bar">
      <strong class="nr-crumb"><span class="nr-cur">Custom records</span></strong>
      <label class="nr-search">
        <Icon name="search" :size="13" />
        <input ref="searchField" v-model="search" placeholder="Search custom records…" aria-label="Search custom records" spellcheck="false" />
        <kbd v-if="!search">/</kbd>
      </label>
      <button type="button" class="nr-type" :aria-pressed="mine" title="Custom records you own" @click="mine = !mine">Mine <b>{{ chipCounts.mine }}</b></button>
      <button type="button" class="nr-type" :aria-pressed="withScripts" title="Custom records with scripts deployed on them" @click="withScripts = !withScripts">With scripts <b>{{ chipCounts.scripts }}</b></button>
      <button type="button" class="nr-type" :aria-pressed="fromBundles" title="Custom records installed by a bundle" @click="fromBundles = !fromBundles">From bundles <b>{{ chipCounts.bundles }}</b></button>
      <span class="nr-sp" />
      <span v-if="notice" class="nr-notice" role="status">{{ notice }}</span>
      <button type="button" class="nr-btn" :disabled="loading" title="Read the custom record types again" @click="load">
        <Icon name="refresh" :size="13" />Refresh
      </button>
    </header>
    <p v-if="error" class="nr-error" role="alert">
      {{ error }}<button type="button" aria-label="Dismiss" @click="error = ''"><Icon name="close" :size="11" /></button>
    </p>
    <div v-else />

    <div class="nr-main" style="grid-template-columns: minmax(0, 1fr) 400px">
      <section class="nr-pane" style="grid-template-rows: auto minmax(0, 1fr)" aria-label="Custom record types">
        <div class="nr-cols nr-head cr-cols" role="row">
          <button
            v-for="column in columns"
            :key="column.key"
            type="button"
            :class="{ sorted: sortKey === column.key, 'nr-num': column.numeric }"
            :aria-sort="sortKey === column.key ? (descending ? 'descending' : 'ascending') : 'none'"
            @click="sortBy(column.key)"
          >{{ column.label }}{{ sortKey === column.key ? (descending ? " ↓" : " ↑") : "" }}</button>
        </div>
        <div class="nr-rows" tabindex="0" role="listbox" aria-label="Custom record types" :aria-busy="loading">
          <div
            v-for="t in visible"
            :key="t.scriptid"
            class="nr-cols nr-r cr-cols"
            role="option"
            :aria-selected="t.scriptid === selectedId"
            :aria-label="t.name"
            @click="select(t.scriptid)"
            @dblclick="open('list')"
          >
            <span class="nr-n" :title="t.name">{{ t.name }}</span>
            <span class="nr-mono" :title="t.scriptid">{{ t.scriptid }}</span>
            <span class="nr-num" :class="{ 'nr-zero': !counts.get(t.scriptid) }" :title="counts.get(t.scriptid) === null ? 'This role cannot count these records' : ''">{{
              counts.has(t.scriptid) ? (counts.get(t.scriptid) === null ? "—" : counts.get(t.scriptid)!.toLocaleString()) : ""
            }}</span>
            <span class="nr-num">{{ fieldCounts.get(t.id) ?? 0 }}</span>
            <span class="nr-tp" :title="t.owner">{{ t.owner || "—" }}</span>
            <span v-if="t.bundles.length" class="nr-bun" :title="t.bundles.map((b) => bundleNames.get(b) || `Bundle ${b}`).join(', ')"><Icon name="lock" :size="12" />{{ bundleOf(t) }}</span>
            <span v-else class="nr-bun nr-f">—</span>
            <span class="nr-f">{{ shortDate(t.modified) }}</span>
          </div>
          <p v-if="loading && !types.length" class="nr-note"><DnaLoader />Reading custom record types…</p>
          <p v-else-if="types.length && !visible.length" class="nr-note">No custom record type matches these filters.</p>
          <p v-else-if="!types.length && !error" class="nr-note">No custom record types.</p>
        </div>
      </section>

      <aside class="nr-pane nr-side" aria-label="Selected custom record type">
        <template v-if="current">
          <div class="nr-ih">
            <strong>{{ current.name }}</strong>
            <span class="nr-sub">{{ current.scriptid }} · #{{ current.id }}</span>
            <p v-if="current.description">{{ current.description }}</p>
            <div class="nr-acts">
              <button type="button" class="nr-btn primary" title="Open the record list in a Browser tab · Enter" @click="open('list')"><Icon name="list" :size="13" />Open list <kbd>↵</kbd></button>
              <button type="button" class="nr-btn" title="New record · N" @click="open('create')"><Icon name="plus" :size="13" />New</button>
              <button type="button" class="nr-btn" title="Edit the record type · E" @click="open('edit')"><Icon name="edit" :size="13" />Edit type</button>
              <button type="button" class="nr-btn" title="Query it in SuiteQL · Q" @click="openQuery"><Icon name="search" :size="13" />SuiteQL</button>
            </div>
          </div>
          <div class="nr-sec">
            <div class="nr-sh"><strong>Fields</strong><span>{{ fields.length }}</span></div>
            <label v-if="fields.length > 6" class="nr-filter">
              <Icon name="search" :size="12" />
              <input ref="fieldFilterField" v-model="fieldFilter" placeholder="Filter fields" aria-label="Filter fields" spellcheck="false" />
              <kbd v-if="!fieldFilter">F</kbd>
            </label>
            <p v-if="detailLoading && !fields.length" class="nr-note"><DnaLoader />Reading fields…</p>
            <p v-else-if="!fields.length" class="nr-note">No custom fields.</p>
            <div v-for="f in shownFields" :key="f.scriptid" class="nr-fr" :title="f.description">
              <b>{{ f.name }}<i v-if="f.mandatory" class="nr-req" title="Mandatory" /></b>
              <span class="nr-id">{{ f.scriptid }}</span>
              <span class="nr-ty">{{ f.type }}<small v-if="f.source">{{ f.source }}</small></span>
            </div>
          </div>
          <div class="nr-sec">
            <div class="nr-sh"><strong>Scripts on this record</strong><span>{{ typeScripts.length }}</span></div>
            <p v-if="!detailLoading && !typeScripts.length" class="nr-note">No script is deployed on this record.</p>
            <button
              v-for="s in typeScripts"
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
          </div>
          <div class="nr-sec">
            <div class="nr-sh">
              <strong>Newest records</strong><span>{{ counts.get(current.scriptid)?.toLocaleString() ?? "" }}</span>
              <button type="button" class="nr-more" title="Search these records · R" @click="openRecords">Open in Records<Icon name="right" :size="12" /></button>
            </div>
            <p v-if="!detailLoading && !newest.length" class="nr-note">No records yet.</p>
            <button v-for="r in newest" :key="String(r.id)" type="button" class="nr-rr" :title="`Open #${r.id} in a Browser tab`" @click="openRecord(r)">
              <span class="nr-id">#{{ r.id }}</span><span>{{ r.name || `Record ${r.id}` }}</span><span class="nr-tm">{{ shortDate(r.lastmodified) }}</span>
            </button>
          </div>
        </template>
        <p v-else-if="!loading" class="nr-note">Select a custom record type.</p>
      </aside>
    </div>
    <footer class="nr-foot">
      <kbd>↑</kbd><kbd>↓</kbd> select · <kbd>↵</kbd> open list · <kbd>N</kbd> new · <kbd>E</kbd> edit type · <kbd>Q</kbd> SuiteQL · <kbd>R</kbd> records · <kbd>C</kbd> copy ID
      <span class="nr-sp" />{{ visible.length }} of {{ types.length }} custom record types{{ search ? ` · ${search}` : "" }}
    </footer>
  </section>
</template>

<style scoped>
.cr-cols {
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.75fr) 62px 44px minmax(0, 0.85fr) minmax(0, 0.95fr) 76px;
}
</style>
