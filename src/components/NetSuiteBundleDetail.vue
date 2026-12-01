<script setup lang="ts">
// A bundle opened in the Bundles view (port of Magic NetSuite's
// BundleDetailView): its components by category and subcategory, the
// Convert to SDF Project action with every state Magic had, and Orvane's
// additions: the conversion as a step trail, recent conversions, a
// component filter, open-in-Scripts, and a compare with another environment.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import {
  SDF_POLL_MS,
  clock,
  formatBytes,
  formatDuration,
  groupComponents,
  lookupTable,
  type Bundle,
  type BundleComponent,
  type CompareState,
  type ComponentsState,
  type Conversion,
  type ConversionRecord,
  type FileState,
} from "../netsuiteBundles";
import { accountOf } from "../netsuiteWorkspace";

const props = defineProps<{
  bundle: Bundle;
  bundles: Bundle[];
  components?: ComponentsState;
  file?: FileState;
  conversion?: Conversion;
  history: ConversionRecord[];
  now: number;
  environments: { value: string; label: string }[];
  compareTarget: string;
  compare?: CompareState;
}>();
const emit = defineEmits<{
  select: [id: string];
  convert: [];
  stop: [];
  "open-sdf": [];
  compare: [environment: string];
  "open-script": [scriptid: string];
  copy: [text: string];
}>();

const root = ref<HTMLElement>();
const rowsEl = ref<HTMLElement>();
const filterField = ref<HTMLInputElement>();
const compareAnchor = ref<HTMLElement>();
const category = ref(""),
  filter = ref(""),
  selectedKey = ref(""),
  compareMenu = ref(false);

const created = computed(() => props.bundle.type === "created");
const list = computed(() => props.components?.list ?? []);
const groups = computed(() => groupComponents(list.value));
const matches = (c: BundleComponent) => {
  const q = filter.value.trim().toLowerCase();
  return !q || [c.name, c.id, c.referencedBy, c.subCategory].some((v) => v.toLowerCase().includes(q));
};
const shown = computed(() =>
  groups.value
    .filter((g) => !category.value || g.category === category.value)
    .map((g) => ({
      ...g,
      subGroups: g.subGroups
        .map((s) => ({ ...s, components: s.components.filter(matches) }))
        .filter((s) => s.components.length),
    }))
    .map((g) => ({ ...g, shownTotal: g.subGroups.reduce((n, s) => n + s.components.length, 0) }))
    .filter((g) => g.shownTotal),
);
const keyOf = (c: BundleComponent) => `${c.category}|${c.subCategory}|${c.id}|${c.name}`;
const flat = computed(() => shown.value.flatMap((g) => g.subGroups.flatMap((s) => s.components)));
const selected = computed(() => flat.value.find((c) => keyOf(c) === selectedKey.value) ?? null);
watch(flat, (rows) => {
  if (!rows.some((c) => keyOf(c) === selectedKey.value)) selectedKey.value = rows[0] ? keyOf(rows[0]) : "";
}, { immediate: true });
watch(() => props.bundle.bundleId, () => {
  category.value = "";
  filter.value = "";
});

/* ---------- SDF conversion ---------- */
const phase = computed(() => props.conversion?.phase ?? "idle");
const busy = computed(() => ["snapshot", "starting", "watching"].includes(phase.value));
const fileState = computed(() => props.file?.state);
const updating = computed(() => busy.value || !!props.conversion?.checking || !!props.conversion?.status?.inProgress);
const convertTitle = computed(() => {
  const c = props.conversion;
  if (c?.statusError) return c.statusError;
  if (c?.status?.inProgress) return "NetSuite has disabled conversion while this bundle is being converted.";
  if (c && !c.checking && c.status && !c.status.buttonFound) return "NetSuite did not expose the Convert to SDF Project action for this bundle.";
  return "Convert to SDF Project · S";
});
type StepState = "done" | "now" | "pending" | "failed";
const steps = computed(() => {
  const c = props.conversion;
  if (!c || c.phase === "idle") return [];
  const at = c.doneAt;
  const since = (t?: number, from = c.startedAt) => (t ? clock(t - from) : "");
  const failedAt = c.phase === "failed" ? (!at.snapshot ? 0 : !at.started ? 1 : 2) : -1;
  const state = (index: number, done: boolean, now: boolean): StepState =>
    failedAt === index ? "failed" : done ? "done" : now ? "now" : "pending";
  const baseline = c.baseline;
  return [
    {
      label: "Snapshot of the result file",
      detail: baseline ? (baseline.exists ? `${baseline.fileName} · ${baseline.lastModified}` : `${baseline.fileName} · not there yet`) : "SuiteBundles/SDF_Conversions",
      state: state(0, !!at.snapshot, c.phase === "snapshot"),
      time: since(at.snapshot),
    },
    {
      label: "Conversion started in NetSuite",
      detail: failedAt === 1 ? c.error : "Convert to SDF Project",
      state: state(1, !!at.started, c.phase === "starting"),
      time: since(at.started),
    },
    {
      label: "Watching for the new archive",
      detail:
        c.phase === "timeout"
          ? "Stopped after 10 min · NetSuite may still be converting"
          : c.phase === "stopped"
            ? "Stopped watching · reopen the bundle to check again"
            : `SuiteBundles/SDF_Conversions · every ${SDF_POLL_MS / 1000} s`,
      state: state(2, !!at.ready, c.phase === "watching"),
      time: c.phase === "watching" ? clock(props.now - c.startedAt) : since(at.ready),
    },
    {
      label: c.phase === "done" ? "Archive updated, project ready" : "Archive updated, project ready",
      detail: c.phase === "done" && fileState.value ? `${fileState.value.fileName} · ${formatBytes(fileState.value.fileSize)}` : "",
      state: (c.phase === "done" ? "done" : "pending") as StepState,
      time: "",
    },
  ];
});
const outcomeLabel = (r: ConversionRecord) =>
  ({
    created: `Created · ${formatDuration(r.ms)}`,
    updated: `Updated · ${formatDuration(r.ms)}`,
    timeout: "Stopped watching after 10 min",
    stopped: `Stopped watching after ${formatDuration(r.ms)}`,
    failed: r.message ? `Failed · ${r.message}` : "Failed to start",
  })[r.outcome];
const outcomeDot = (r: ConversionRecord) => (r.outcome === "created" || r.outcome === "updated" ? "on" : r.outcome === "failed" ? "fail" : "warn");
const when = (at: number) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/* ---------- Compare ---------- */
const targetLabel = computed(() => props.environments.find((e) => e.value === props.compareTarget)?.label || accountOf(props.compareTarget));
const targetShort = computed(() => accountOf(props.compareTarget));
type Presence = "present" | "missing" | "unchecked" | "none" | "loading";
function presence(c: BundleComponent): Presence {
  if (!props.compareTarget) return "none";
  const id = c.id.trim();
  if (!id || !lookupTable(id)) return "none";
  if (!props.compare || props.compare.loading) return "loading";
  if (props.compare.error) return "unchecked";
  if (props.compare.unchecked?.includes(id)) return "unchecked";
  return props.compare.found?.[id.toLowerCase()] ? "present" : "missing";
}
const compareSummary = computed(() => {
  if (!props.compareTarget || !props.compare || props.compare.loading) return "";
  if (props.compare.error) return `${targetShort.value} · ${props.compare.error}`;
  const counts = { present: 0, missing: 0, unchecked: 0 };
  for (const c of list.value) {
    const p = presence(c);
    if (p === "present" || p === "missing" || p === "unchecked") counts[p]++;
  }
  return `${targetShort.value} · ${counts.present} present · ${counts.missing} missing${counts.unchecked ? ` · ${counts.unchecked} not checked` : ""}`;
});
function chooseCompare(value: string) {
  compareMenu.value = false;
  emit("compare", value);
}
function toggleCompare() {
  if (props.compareTarget) emit("compare", "");
  else compareMenu.value = !compareMenu.value;
}
function outside(event: Event) {
  if (compareMenu.value && !compareAnchor.value?.contains(event.target as Node)) compareMenu.value = false;
}

/* ---------- Rows and keys ---------- */
const isScript = (c: BundleComponent) => /^customscript_?/i.test(c.id.trim());
function selectRow(c: BundleComponent) {
  selectedKey.value = keyOf(c);
}
function move(step: number) {
  const rows = flat.value;
  if (!rows.length) return;
  const index = rows.findIndex((c) => keyOf(c) === selectedKey.value);
  selectedKey.value = keyOf(rows[Math.max(0, Math.min(rows.length - 1, index < 0 ? 0 : index + step))]!);
  void nextTick(() => rowsEl.value?.querySelector('.bn-cr[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function cycleCategory(step: number) {
  const names = ["", ...groups.value.map((g) => g.category)];
  const index = names.indexOf(category.value);
  category.value = names[(index + step + names.length) % names.length]!;
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea, [contenteditable='true']");
  if (event.key === "Escape" && compareMenu.value) {
    event.preventDefault();
    compareMenu.value = false;
    return;
  }
  if (event.key === "/" && !typing) {
    event.preventDefault();
    filterField.value?.focus();
    return;
  }
  if (typing) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (filter.value) filter.value = "";
      else rowsEl.value?.focus();
    } else if (event.key === "ArrowDown") event.preventDefault(), rowsEl.value?.focus();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const k = event.key.toLowerCase();
  if (event.key === "ArrowDown" || event.key === "ArrowUp") event.preventDefault(), move(event.key === "ArrowDown" ? 1 : -1);
  else if (event.key === "[" || event.key === "]") event.preventDefault(), cycleCategory(event.key === "]" ? 1 : -1);
  else if (event.key === "Enter" && selected.value && isScript(selected.value)) event.preventDefault(), emit("open-script", selected.value.id.trim());
  else if (k === "c" && selected.value?.id) event.preventDefault(), emit("copy", selected.value.id.trim());
  else if (k === "p") event.preventDefault(), toggleCompare();
  else if (k === "s" && created.value && props.conversion?.status?.canConvert && !busy.value) event.preventDefault(), emit("convert");
  else if (k === "o" && created.value && fileState.value?.exists && !updating.value) event.preventDefault(), emit("open-sdf");
}
onMounted(() => {
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("orvane:guest-pointer-down", outside);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("orvane:guest-pointer-down", outside);
});
const installed = computed(() => props.bundles.filter((b) => b.type === "installed"));
const createdList = computed(() => props.bundles.filter((b) => b.type === "created"));
const navGroups = computed(() =>
  [
    { label: "Installed", list: installed.value },
    { label: "Created", list: createdList.value },
  ].filter((g) => g.list.length),
);
</script>

<template>
  <div ref="root" class="bn-view bn-v-bundle" @keydown="key">
    <div class="bn-cols-bundle">
      <nav class="bn-narrow bn-scroll" aria-label="Bundles">
        <template v-for="g in navGroups" :key="g.label">
          <div class="bn-group">{{ g.label }} · {{ g.list.length }}</div>
          <button
            v-for="b in g.list"
            :key="`${b.type}:${b.bundleId}`"
            type="button"
            class="bn-nr"
            :aria-current="b.bundleId === bundle.bundleId ? 'true' : undefined"
            @click="emit('select', b.bundleId)"
          >
            <span class="bn-n">{{ b.name }}</span><span class="c">v{{ b.version }}</span><span class="id">{{ b.bundleId }}</span>
          </button>
        </template>
      </nav>

      <section class="bn-main" aria-label="Components">
        <div class="bn-mh">
          <div class="who">
            <strong>
              <span class="bn-mh-name">{{ bundle.name }}</span>
              <span class="bn-tag">Bundle {{ bundle.bundleId }}</span>
              <span class="bn-tag" :class="bundle.type"><i class="bn-dot" :class="bundle.type" />{{ created ? "Created" : "Installed" }}</span>
            </strong>
            <span>{{ [bundle.appId, `v${bundle.version}`, components?.list ? `${list.length} components` : ""].filter(Boolean).join(" · ") }}</span>
          </div>
          <template v-if="created">
            <button
              v-if="fileState?.exists"
              type="button"
              class="bn-btn ghost"
              :disabled="updating"
              :title="updating ? 'The SDF project is being updated' : `Open ${fileState.fileName} · O`"
              @click="emit('open-sdf')"
            >
              <Icon name="folder" :size="13" />Open SDF project
            </button>
            <span v-if="phase === 'snapshot' || phase === 'starting'" class="bn-running" role="status"><DnaLoader />Starting conversion</span>
            <span v-else-if="phase === 'watching'" class="bn-running" role="status" title="Watching SuiteBundles/SDF_Conversions for the result">
              <DnaLoader />Converting to SDF · {{ clock(now - (conversion?.startedAt ?? now)) }}
            </span>
            <button v-else-if="conversion?.checking" type="button" class="bn-btn" disabled><DnaLoader />Checking SDF status</button>
            <button v-else-if="conversion?.status?.inProgress" type="button" class="bn-btn" disabled :title="convertTitle">
              <Icon name="clock" :size="13" />SDF conversion in progress
            </button>
            <button v-else-if="conversion?.status?.canConvert" type="button" class="bn-btn primary" :title="convertTitle" @click="emit('convert')">
              <Icon name="box" :size="13" />Convert to SDF project
            </button>
            <button v-else type="button" class="bn-btn" disabled :title="convertTitle">
              <Icon name="box" :size="13" />SDF conversion unavailable
            </button>
          </template>
        </div>
        <div class="bn-ctools">
          <div class="bn-cats" role="tablist" aria-label="Categories">
            <button type="button" class="bn-cat" role="tab" :aria-selected="category === ''" @click="category = ''">All<b>{{ list.length }}</b></button>
            <button
              v-for="g in groups"
              :key="g.category"
              type="button"
              class="bn-cat"
              role="tab"
              :aria-selected="category === g.category"
              @click="category = g.category"
            >
              {{ g.category }}<b>{{ g.total }}</b>
            </button>
          </div>
          <span class="bn-sp" />
          <label class="bn-fs bn-cfilter">
            <Icon name="search" :size="12" />
            <input ref="filterField" v-model="filter" placeholder="Filter" aria-label="Filter components" spellcheck="false" />
            <kbd v-if="!filter">/</kbd>
          </label>
          <span ref="compareAnchor" class="bn-anchor">
            <button
              type="button"
              class="bn-btn"
              :aria-pressed="!!compareTarget"
              :aria-expanded="compareMenu"
              :title="compareTarget ? `Stop comparing with ${targetLabel} · P` : 'Compare with another environment · P'"
              @click="toggleCompare"
            >
              <Icon name="swap" :size="13" />{{ compareTarget ? `vs ${targetShort}` : "Compare" }}
            </button>
            <div v-if="compareMenu" class="bn-pop bn-compare-menu select-popover" role="listbox" aria-label="Compare with">
              <div class="bn-pop-label">Compare with</div>
              <button
                v-for="e in environments"
                :key="e.value"
                type="button"
                class="bn-pop-item"
                role="option"
                @click="chooseCompare(e.value)"
              >
                <Icon name="globe" :size="13" />{{ e.label }}
              </button>
              <p v-if="!environments.length" class="bn-note">Sign in to another NetSuite environment in Browser to compare.</p>
            </div>
          </span>
        </div>
        <div class="bn-ccols bn-chead" :class="{ compare: !!compareTarget }" role="row">
          <span>Name</span><span>Script / record ID</span><span>Referenced by</span><span>Locked</span>
          <span v-if="compareTarget" :title="targetLabel">{{ targetShort }}</span><span />
        </div>
        <div ref="rowsEl" class="bn-crows bn-scroll" tabindex="0" role="listbox" aria-label="Bundle components" :aria-busy="components?.loading">
          <p v-if="components?.error" class="bn-note bad">{{ components.error }}</p>
          <p v-else-if="!components?.list" class="bn-note"><DnaLoader />Loading components…</p>
          <p v-else-if="!list.length" class="bn-note">No components found for this bundle.</p>
          <p v-else-if="!shown.length" class="bn-note">No component matches this filter.</p>
          <template v-for="g in shown" :key="g.category">
            <div class="bn-gl">{{ g.category }} · {{ g.shownTotal }}</div>
            <template v-for="s in g.subGroups" :key="s.subCategory">
              <div v-if="s.subCategory" class="bn-sg"><Icon name="folder" :size="12" />{{ s.subCategory }}<span class="c">{{ s.components.length }}</span></div>
              <div
                v-for="c in s.components"
                :key="keyOf(c)"
                class="bn-ccols bn-cr"
                :class="{ compare: !!compareTarget, miss: presence(c) === 'missing' }"
                role="option"
                :aria-selected="keyOf(c) === selectedKey"
                :aria-label="c.name"
                @click="selectRow(c)"
                @dblclick="isScript(c) && emit('open-script', c.id.trim())"
              >
                <span class="nm" :title="c.name">{{ c.name }}</span>
                <span v-if="c.id" class="cid" :title="c.id">{{ c.id }}</span><span v-else class="bn-tp">—</span>
                <span class="bn-tp" :title="c.referencedBy">{{ c.referencedBy || "—" }}</span>
                <span v-if="c.isLocked" class="lock"><Icon name="lock" :size="11" />Yes</span><span v-else class="bn-tp">No</span>
                <span v-if="compareTarget" class="prod" :class="presence(c)">
                  <template v-if="presence(c) === 'present'"><i class="bn-dot on" />Present</template>
                  <template v-else-if="presence(c) === 'missing'"><i class="bn-dot hollow" />Missing</template>
                  <template v-else-if="presence(c) === 'unchecked'"><i class="bn-dot" />Not checked</template>
                  <template v-else-if="presence(c) === 'loading'">…</template>
                  <template v-else>—</template>
                </span>
                <span class="ra">
                  <button v-if="isScript(c)" type="button" class="bn-icon" :title="`Open ${c.id} in Scripts · ↵`" aria-label="Open in Scripts" @click.stop="emit('open-script', c.id.trim())"><Icon name="code" :size="12" /></button>
                  <button v-if="c.id" type="button" class="bn-icon" title="Copy ID · C" aria-label="Copy ID" @click.stop="emit('copy', c.id.trim())"><Icon name="copy" :size="12" /></button>
                </span>
              </div>
            </template>
          </template>
        </div>
      </section>

      <aside class="bn-side" aria-label="Bundle info">
        <div class="bn-sec">
          <div class="bn-sh"><strong>Bundle info</strong></div>
          <dl>
            <dt>Bundle ID</dt><dd class="m">{{ bundle.bundleId }}</dd>
            <dt>Version</dt><dd>{{ bundle.version || "—" }}</dd>
            <template v-if="bundle.appId"><dt>App ID</dt><dd class="m" :title="bundle.appId">{{ bundle.appId }}</dd></template>
            <dt>Created by</dt><dd>{{ bundle.createdBy || "—" }}</dd>
            <dt>Created on</dt><dd>{{ bundle.createdOn || "—" }}</dd>
            <dt>Last update</dt><dd>{{ bundle.lastUpdate || "—" }}</dd>
          </dl>
          <p v-if="bundle.abstract" class="bn-abs">{{ bundle.abstract }}</p>
        </div>
        <div v-if="created" class="bn-sec">
          <div class="bn-sh">
            <strong>SDF conversion</strong><span class="bn-sp" />
            <button v-if="phase === 'watching'" type="button" class="bn-btn ghost bn-small" @click="emit('stop')">Stop watching</button>
          </div>
          <ol v-if="steps.length" class="bn-trail" aria-label="Conversion steps">
            <li v-for="s in steps" :key="s.label" :class="s.state">
              <span class="mk">
                <svg v-if="s.state === 'done'" class="bn-tick" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg>
                <DnaLoader v-else-if="s.state === 'now'" />
                <Icon v-else-if="s.state === 'failed'" name="alert" :size="12" />
                <i v-else class="d9" />
              </span>
              <div class="tx"><div class="t">{{ s.label }}</div><div v-if="s.detail" class="d" :title="s.detail">{{ s.detail }}</div></div>
              <span class="tm">{{ s.time }}</span>
            </li>
          </ol>
          <template v-else>
            <p v-if="file?.error" class="bn-note bad">{{ file.error }}</p>
            <p v-else-if="!fileState" class="bn-note"><DnaLoader />Looking for the archive…</p>
            <template v-else-if="fileState.exists">
              <div class="bn-line"><i class="bn-dot on" /><span class="bn-mono strong">{{ fileState.fileName }}</span></div>
              <div class="bn-line faint">{{ formatBytes(fileState.fileSize) }} · converted {{ fileState.lastModified }}</div>
            </template>
            <div v-else class="bn-line faint">No SDF project yet. Convert the bundle to create sdf_conversion_{{ bundle.bundleId }}.zip.</div>
            <p v-if="conversion?.statusError" class="bn-note bad">{{ conversion.statusError }}</p>
          </template>
          <p v-if="phase === 'failed' && conversion?.error" class="bn-note bad">{{ conversion.error }}</p>
        </div>
        <div v-if="created && history.length" class="bn-sec">
          <div class="bn-sh"><strong>Recent conversions</strong><span>{{ history.length }}</span></div>
          <div class="bn-jobs">
            <div v-for="r in history" :key="r.at" class="bn-job" :title="r.message">
              <i class="bn-dot" :class="outcomeDot(r)" /><span>{{ outcomeLabel(r) }}</span><span class="tm">{{ when(r.at) }}</span>
            </div>
          </div>
        </div>
      </aside>
    </div>
    <footer class="bn-foot">
      <kbd>Esc</kbd> bundles <kbd>↑</kbd><kbd>↓</kbd> component <kbd>[</kbd><kbd>]</kbd> category <kbd>↵</kbd> open script <kbd>C</kbd> copy ID <kbd>P</kbd> compare
      <template v-if="created"><kbd>S</kbd> convert to SDF <kbd>O</kbd> SDF project</template>
      <span class="bn-sp" />
      <span v-if="compareTarget && compare?.loading" class="bn-loading"><DnaLoader />Comparing with {{ targetShort }}</span>
      <span v-else-if="compareSummary">{{ compareSummary }}</span>
    </footer>
  </div>
</template>

<style>
.ns-bundles .bn-cols-bundle {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr) 320px;
  min-height: 0;
}
.ns-bundles .bn-narrow {
  overflow: auto;
  padding: 6px;
  border-right: 1px solid var(--bn-line);
}
.ns-bundles .bn-group {
  padding: 8px 8px 4px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #7a8f9b;
}
.ns-bundles .bn-nr {
  display: grid !important;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0 8px;
  width: 100%;
  padding: 6px 8px !important;
  border-radius: 6px;
  align-items: center;
  text-align: left;
}
.ns-bundles .bn-nr:hover {
  background: var(--bn-hover) !important;
}
.ns-bundles .bn-nr[aria-current="true"] {
  background: var(--bn-select) !important;
}
.ns-bundles .bn-nr .id {
  font: 11px var(--bn-mono);
  color: var(--bn-faint);
}
.ns-bundles .bn-nr .c {
  grid-row: 1 / 3;
  grid-column: 2;
  font-size: 11px;
  color: var(--bn-faint);
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-main {
  display: grid;
  grid-template-rows: auto auto auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--bn-line);
}
.ns-bundles .bn-mh {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px 6px;
  min-width: 0;
}
.ns-bundles .bn-mh .who {
  flex: 1;
  min-width: 0;
}
.ns-bundles .bn-mh strong {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--bn-strong);
  white-space: nowrap;
}
.ns-bundles .bn-mh-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-mh .who > span {
  display: block;
  font: 11px var(--bn-mono);
  color: var(--bn-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-ctools {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px 8px;
  border-bottom: 1px solid var(--bn-line);
  min-width: 0;
}
.ns-bundles .bn-cats {
  display: flex;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
}
.ns-bundles .bn-cat {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px !important;
  border-radius: 7px;
  font-size: 11.5px;
  color: var(--bn-muted);
  white-space: nowrap;
}
.ns-bundles .bn-cat:hover {
  background: var(--bn-hover) !important;
}
.ns-bundles .bn-cat[aria-selected="true"] {
  background: var(--bn-select) !important;
  color: var(--bn-strong);
}
.ns-bundles .bn-cat b {
  font-weight: 500;
  color: var(--bn-faint);
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-cfilter {
  width: 150px;
  flex: none;
}
.ns-bundles .bn-anchor {
  position: relative;
  flex: none;
}
.ns-bundles .bn-compare-menu {
  top: calc(100% + 6px);
  right: 0;
  width: 280px;
}
.ns-bundles .bn-ccols {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.5fr) minmax(0, 1fr) 54px 52px;
  gap: 10px;
  align-items: center;
  padding: 0 12px;
}
.ns-bundles .bn-ccols.compare {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.5fr) minmax(0, 1fr) 54px 96px 52px;
}
.ns-bundles .bn-chead {
  height: 30px;
  background: #f1f5f7;
  border-bottom: 1px solid var(--bn-line);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--bn-muted);
  white-space: nowrap;
}
.ns-bundles .bn-chead > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-crows {
  overflow: auto;
  padding-bottom: 8px;
  outline: none;
}
.ns-bundles .bn-gl {
  padding: 12px 12px 4px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #7a8f9b;
}
.ns-bundles .bn-sg {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  margin: 2px 8px 0;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--bn-hover);
  font-size: 12px;
  font-weight: 600;
  color: var(--bn-strong);
}
.ns-bundles .bn-sg svg {
  color: var(--bn-accent);
}
.ns-bundles .bn-sg .c {
  margin-left: auto;
  font-weight: 500;
  font-size: 11.5px;
  color: var(--bn-faint);
}
.ns-bundles .bn-cr {
  height: 32px;
  margin: 0 8px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  cursor: default;
}
.ns-bundles .bn-cr:hover {
  background: var(--bn-hover);
}
.ns-bundles .bn-cr.miss {
  background: #fbf6ec;
}
.ns-bundles .bn-cr[aria-selected="true"] {
  background: var(--bn-select);
}
.ns-bundles .bn-cr .nm {
  color: var(--bn-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-cr .cid {
  font: 11.5px var(--bn-mono);
  color: var(--bn-link);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-cr .lock {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--bn-warn);
}
.ns-bundles .bn-cr .prod {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  white-space: nowrap;
  color: var(--bn-muted);
}
.ns-bundles .bn-cr .prod.missing {
  color: #8a6a33;
}
.ns-bundles .bn-cr .ra {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
  opacity: 0;
}
.ns-bundles .bn-cr:hover .ra,
.ns-bundles .bn-cr[aria-selected="true"] .ra {
  opacity: 1;
}
.ns-bundles .bn-cr .ra .bn-icon {
  width: 22px;
  height: 22px;
}
.ns-bundles .bn-small {
  height: 22px !important;
}
.ns-bundles .bn-trail {
  display: grid;
  margin: 2px 0 0;
  padding: 0;
  list-style: none;
}
.ns-bundles .bn-trail li {
  position: relative;
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  padding: 4px 0;
}
.ns-bundles .bn-trail li:not(:last-child)::before {
  content: "";
  position: absolute;
  left: 7px;
  top: 20px;
  bottom: -6px;
  width: 1px;
  background: #d3dee5;
}
.ns-bundles .bn-trail .mk {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  color: var(--bn-fail);
}
.ns-bundles .bn-trail .d9 {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid #b3c2cb;
  background: #f7f9fa;
}
.ns-bundles .bn-tick {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: var(--bn-ok);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ns-bundles .bn-tick path {
  stroke-dasharray: 14;
  animation: bn-draw 0.26s ease-out;
}
@keyframes bn-draw {
  from {
    stroke-dashoffset: 14;
  }
}
.ns-bundles .bn-trail .tx {
  min-width: 0;
}
.ns-bundles .bn-trail .t {
  font-size: 12px;
}
.ns-bundles .bn-trail .now .t {
  color: var(--bn-strong);
  font-weight: 500;
}
.ns-bundles .bn-trail .pending .t {
  color: var(--bn-faint);
}
.ns-bundles .bn-trail .failed .t {
  color: var(--bn-fail);
}
.ns-bundles .bn-trail .d {
  font: 11px var(--bn-mono);
  color: var(--bn-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-trail .tm,
.ns-bundles .bn-job .tm {
  padding-top: 1px;
  font: 11px var(--bn-mono);
  color: var(--bn-faint);
  font-variant-numeric: tabular-nums;
}
.ns-bundles .bn-jobs {
  display: grid;
  gap: 1px;
}
.ns-bundles .bn-job {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 12px;
}
.ns-bundles .bn-job span:nth-child(2) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-job:hover {
  background: var(--bn-hover);
}
</style>
