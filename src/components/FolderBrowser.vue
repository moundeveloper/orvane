<script setup lang="ts">
// The project folder browser for a new agent chat (UI Maker "Project folder
// picker" r1, Pinned popover). Pinned projects on top, then the folders of
// the current place under a clickable path. Enter picks the highlighted row,
// → goes inside, ← goes up, Ctrl+Enter picks the folder you are in. Typing
// filters; an absolute path + Enter picks it, Tab goes into it.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import {
  api as fileRequest,
  baseName,
  crumbs,
  parentOf,
  samePath,
  type FileEntry,
  type Roots,
} from "./files/explorer";
import { isPinned, loadPinnedProjects, pinnedProjects, togglePin } from "../pinnedFolders";

const props = defineProps<{ start?: string }>();
const emit = defineEmits<{ pick: [path: string]; close: [] }>();

type Row = { name: string; path: string; kind: "git" | "pin" | "folder" };

const panel = ref<HTMLElement>();
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const trail = ref<HTMLElement>();
const query = ref("");
const current = ref("");
const folders = ref<FileEntry[]>([]);
const selected = ref(0);
const error = ref("");
const busy = ref(false);
let revision = 0;

const absolute = (text: string) => /^([a-z]:[\\/]?|\\\\|\/)/i.test(text);
const typedPath = computed(() => (absolute(query.value.trim()) ? query.value.trim() : ""));
const filter = computed(() => (typedPath.value ? "" : query.value.trim().toLowerCase()));

const pinnedRows = computed<Row[]>(() =>
  pinnedProjects.value
    .filter((item) => !filter.value || item.name.toLowerCase().includes(filter.value))
    .map((item) => ({ name: item.name, path: item.path, kind: item.source })),
);
const folderRows = computed<Row[]>(() =>
  folders.value
    .filter((entry) => !filter.value || entry.name.toLowerCase().includes(filter.value))
    .map((entry) => ({ name: entry.name, path: entry.path, kind: "folder" })),
);
const rows = computed(() => [...pinnedRows.value, ...folderRows.value]);
const path = computed(() => crumbs(current.value));

// Pinning adds a row above: the highlight stays on the same folder.
watch(rows, (value, before) => {
  const was = before?.[selected.value];
  if (was) {
    const kept = value.findIndex((row) => row.kind === was.kind && samePath(row.path, was.path));
    if (kept >= 0) return void (selected.value = kept);
  }
  if (selected.value >= value.length) selected.value = Math.max(0, value.length - 1);
});
watch(filter, () => (selected.value = 0));

async function browse(target?: string, focus?: string) {
  const request = ++revision;
  busy.value = true;
  error.value = "";
  try {
    const directory = target || (await fileRequest<Roots>("roots")).home;
    const entries = await fileRequest<{ entries: FileEntry[] }>("list", { path: directory });
    if (request !== revision) return;
    current.value = directory;
    folders.value = entries.entries.filter((entry) => entry.dir && !entry.hidden);
    const at = focus ? folderRows.value.findIndex((row) => samePath(row.path, focus)) : -1;
    selected.value = at >= 0 ? pinnedRows.value.length + at : pinnedRows.value.length ? pinnedRows.value.length : 0;
    await nextTick();
    if (trail.value) trail.value.scrollLeft = trail.value.scrollWidth;
    reveal();
  } catch (failure) {
    if (request === revision) error.value = (failure as Error).message;
  } finally {
    if (request === revision) busy.value = false;
  }
}

function reveal() {
  const box = list.value;
  const row = box?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!box || !row) return;
  if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop - 4;
  else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
    box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight + 4;
}

function open(row = rows.value[selected.value]) {
  if (!row) return;
  query.value = "";
  void browse(row.path);
}
function up() {
  const parent = parentOf(current.value);
  if (parent) void browse(parent, current.value);
}
/** An absolute path the user typed is checked before it is picked. */
async function pickTyped() {
  const target = typedPath.value;
  error.value = "";
  try {
    await fileRequest("list", { path: target });
    emit("pick", target);
  } catch (failure) {
    error.value = (failure as Error).message;
  }
}

function key(event: KeyboardEvent) {
  const text = query.value;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("close");
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const count = rows.value.length || 1;
    selected.value = (selected.value + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
    void nextTick(reveal);
  } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (current.value) emit("pick", current.value);
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (typedPath.value) void pickTyped();
    else if (rows.value[selected.value]) emit("pick", rows.value[selected.value]!.path);
  } else if (event.key === "Tab" && typedPath.value) {
    event.preventDefault();
    const target = typedPath.value;
    query.value = "";
    void browse(target);
  } else if (event.key === "ArrowRight" && !text) {
    event.preventDefault();
    open();
  } else if (event.key === "ArrowLeft" && !text) {
    event.preventDefault();
    up();
  } else if (event.key.toLowerCase() === "p" && event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const row = rows.value[selected.value];
    if (row) void togglePin(row.path);
  }
}

function outside(event: Event) {
  if (event.type === "orvane:guest-pointer-down" || !panel.value?.contains(event.target as Node)) emit("close");
}
onMounted(async () => {
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("orvane:guest-pointer-down", outside);
  void loadPinnedProjects();
  const start = props.start?.trim();
  await browse(start ? (parentOf(start) ?? start) : undefined, start);
  input.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  revision++;
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("orvane:guest-pointer-down", outside);
});
</script>

<template>
  <div ref="panel" class="folder-browser select-popover" role="dialog" aria-label="Choose a project folder" @keydown="key">
    <label class="fb-search">
      <Icon name="search" :size="14" />
      <input
        ref="input"
        class="fb-input"
        v-model="query"
        aria-label="Project folder"
        placeholder="Search projects or type a path"
        autocomplete="off"
        spellcheck="false"
      />
      <kbd>Esc</kbd>
    </label>
    <p v-if="error" class="fb-error" role="alert">{{ error }}</p>
    <div ref="list" class="fb-list" role="listbox" aria-label="Folders" :aria-busy="busy">
      <template v-if="pinnedRows.length">
        <div class="fb-section">Pinned</div>
        <div
          v-for="(row, index) in pinnedRows"
          :key="'p' + row.path"
          class="fb-row"
          role="option"
          :aria-selected="index === selected"
          :title="row.path"
          @pointerenter="selected = index"
          @click="emit('pick', row.path)"
        >
          <Icon :name="row.kind === 'git' ? 'git' : 'pin'" :size="14" />
          <span class="fb-name fb-strong">{{ row.name }}</span>
          <span class="fb-path">{{ row.path }}</span>
        </div>
      </template>
      <div class="fb-crumbs">
        <!-- A long path keeps its end in view; the start is clipped. -->
        <span ref="trail" class="fb-trail" :title="current">
          <template v-for="(crumb, index) in path" :key="crumb.path">
            <span v-if="index" class="fb-sep">›</span>
            <button
              type="button"
              tabindex="-1"
              :class="{ 'fb-here': index === path.length - 1 }"
              @click="query = ''; browse(crumb.path)"
            >
              {{ crumb.name }}
            </button>
          </template>
        </span>
        <button
          type="button"
          tabindex="-1"
          class="fb-up"
          :disabled="!parentOf(current)"
          @click="up"
        >
          <Icon name="back" :size="12" />Up<kbd>←</kbd>
        </button>
      </div>
      <div
        v-for="(row, index) in folderRows"
        :key="row.path"
        class="fb-row"
        role="option"
        :aria-selected="pinnedRows.length + index === selected"
        @pointerenter="selected = pinnedRows.length + index"
        @click="emit('pick', row.path)"
        @dblclick="open(row)"
      >
        <Icon name="folder" :size="14" />
        <span class="fb-name">{{ row.name }}</span>
        <span class="fb-end">
          <button
            type="button"
            tabindex="-1"
            class="fb-icon fb-pin"
            :aria-pressed="isPinned(row.path)"
            :aria-label="`${isPinned(row.path) ? 'Unpin' : 'Pin'} ${row.name}`"
            title="Pin  Ctrl+P"
            @click.stop="togglePin(row.path)"
          >
            <Icon name="pin" :size="13" />
          </button>
          <button
            type="button"
            tabindex="-1"
            class="fb-icon fb-go"
            :aria-label="`Open ${row.name}`"
            title="Open  →"
            @click.stop="open(row)"
          >
            <Icon name="right" :size="13" />
          </button>
        </span>
      </div>
      <p v-if="!busy && !folderRows.length" class="fb-empty">
        {{ filter ? "No folders match" : "No subfolders · Ctrl+Enter picks this folder" }}
      </p>
    </div>
    <div class="fb-foot">
      <span class="fb-count" :title="current">{{ baseName(current) }} · {{ folders.length }} folders</span>
      <span><kbd>↑</kbd><kbd>↓</kbd>move</span>
      <span><kbd>→</kbd>open</span>
      <span><kbd>Enter</kbd>pick</span>
      <span><kbd>Ctrl Enter</kbd>this folder</span>
    </div>
  </div>
</template>

<style scoped>
.folder-browser {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 30;
  display: flex;
  flex-direction: column;
  width: min(500px, 100%);
  max-height: min(420px, 60cqh);
  border: 1px solid #d3dee5;
  border-radius: 10px;
  background: var(--pop-bg, #fbfcfd);
  box-shadow: 0 1px 2px #263f5514, 0 12px 30px #263f5526;
  color: var(--pop-text, #455968);
  font-size: 12.5px;
  overflow: hidden;
  animation: fb-in 120ms ease-out;
}
@keyframes fb-in {
  from {
    opacity: 0;
  }
}
.fb-search {
  display: flex;
  flex: none;
  align-items: center;
  gap: 9px;
  height: 38px;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--pop-line, #e3eaee);
  color: var(--pop-muted, #6f8998);
}
.fb-search input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  border-radius: 6px;
  border: 0;
  outline: 0;
  background: none;
  color: var(--pop-text, #273f50);
  font: inherit;
  font-size: 13px;
}
/* Beats the global field focus tint so it can follow a dark launcher glass. */
.folder-browser .fb-search .fb-input.fb-input.fb-input:focus {
  background-color: var(--pop-field, #e7eff3);
}
.fb-search input::placeholder {
  color: var(--pop-muted, #5d7381);
}
.fb-error {
  margin: 0;
  padding: 6px 12px;
  color: #a0624f;
  font-size: 12px;
}
.fb-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 6px 6px;
}
.fb-section {
  padding: 8px 6px 3px;
  color: var(--pop-muted, #5d7381);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.fb-row {
  display: grid;
  grid-template-columns: 16px auto minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  height: 30px;
  padding: 0 4px 0 8px;
  border-radius: 6px;
  cursor: default;
}
.fb-row[aria-selected="true"] {
  background: var(--pop-hover, #e4edf2);
  color: var(--pop-hover-text, inherit);
}
.fb-row > :deep(svg) {
  color: var(--pop-muted, #6f8998);
}
.fb-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fb-strong {
  color: var(--pop-text, #273f50);
  font-weight: 500;
}
.fb-path {
  overflow: hidden;
  color: var(--pop-muted, #5d7381);
  font: 11px "Cascadia Code", Consolas, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fb-row[aria-selected="true"] :is(.fb-name, .fb-path) {
  color: var(--pop-hover-text, #273f50);
}
.fb-row[aria-selected="true"] > :deep(svg) {
  color: var(--pop-hover-text, #6f8998);
}
.fb-end {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
}
.fb-icon {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  opacity: 0;
  cursor: pointer;
}
.fb-row:hover .fb-icon,
.fb-row[aria-selected="true"] .fb-icon,
.fb-pin[aria-pressed="true"] {
  opacity: 1;
}
.fb-pin[aria-pressed="true"] {
  color: var(--pop-hover-text, #365f78);
}
.fb-icon:hover {
  background: var(--pop-field, #dae6ed);
}
.fb-crumbs {
  display: flex;
  align-items: center;
  gap: 1px;
  margin: 4px -6px 2px;
  padding: 4px 10px;
  border-top: 1px solid var(--pop-line, #e3eaee);
}
.fb-crumbs:first-child {
  border-top: 0;
}
.fb-crumbs button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--pop-muted, #5d7381);
  font: 11.5px "Cascadia Code", Consolas, monospace;
  white-space: nowrap;
  cursor: pointer;
}
.fb-crumbs button:hover:not(:disabled) {
  background: var(--pop-field, #eef3f6);
  color: var(--pop-text, #273f50);
}
.fb-crumbs .fb-here {
  color: var(--pop-text, #273f50);
  font-weight: 600;
}
.fb-trail {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 1px;
  min-width: 0;
  overflow: hidden;
}
.fb-trail > * {
  flex: none;
}
.fb-crumbs .fb-up {
  flex: none;
  margin-left: 6px;
  font-family: inherit;
  font-size: 12px;
}
.fb-crumbs .fb-up:disabled {
  opacity: 0.5;
  cursor: default;
}
.fb-sep {
  color: var(--pop-muted, #5d7381);
  font-size: 11px;
}
.fb-empty {
  margin: 0;
  padding: 8px 10px;
  color: var(--pop-muted, #5d7381);
  font-size: 12px;
}
.fb-foot {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  height: 30px;
  padding: 0 12px;
  border-top: 1px solid var(--pop-line, #e3eaee);
  color: var(--pop-muted, #5d7381);
  font-size: 11px;
  white-space: nowrap;
}
.fb-foot span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.fb-foot .fb-count {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}
kbd {
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid #d6e0e6;
  border-bottom-width: 2px;
  border-radius: 4px;
  background: #fbfcfd;
  color: #5d7381;
  font: 10.5px/14px "Cascadia Code", Consolas, monospace;
  text-align: center;
}
</style>
