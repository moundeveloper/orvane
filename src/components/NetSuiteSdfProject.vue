<script setup lang="ts">
// A created bundle's SDF project (port of Magic NetSuite's
// BundleSdfProjectView): NetSuite's sdf_conversion_<id>.zip unpacked
// read-only, with a generated manifest.xml and its feature dependencies.
// Orvane's additions: feature pills list the files that need them, Extract
// to folder, SDF object counts and a check against the bundle's components.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import FolderBrowser from "./FolderBrowser.vue";
import NetSuiteFileEditor from "./NetSuiteFileEditor.vue";
import { api as fileApi } from "./files/explorer";
import { message, type Row } from "../netsuiteScripts";
import { formatBytes, lookupIds, type Bundle, type BundleComponent, type SdfFileState } from "../netsuiteBundles";
import {
  buildTree,
  extension,
  fromBase64,
  isText,
  mimeOf,
  objectCounts,
  previewKind,
  readZip,
  textOf,
  toBase64,
  walk,
  writeZip,
  type ProjectEntry,
  type ZipEntry,
} from "../netsuiteSdf";
import { generateSdfManifest, type SdfManifestAnalysis } from "../netsuiteSdfManifest";

const props = defineProps<{
  bundle: Bundle;
  request: (op: string, args?: Record<string, unknown>) => Promise<Row>;
  components?: BundleComponent[];
}>();
const emit = defineEmits<{ notice: [text: string] }>();

const root = ref<HTMLElement>();
const treeEl = ref<HTMLElement>();
const filterField = ref<HTMLInputElement>();
const loading = ref(true),
  error = ref(""),
  actionError = ref("");
const file = ref<SdfFileState | null>(null);
const roots = shallowRef<ProjectEntry[]>([]);
const analysis = shallowRef<SdfManifestAnalysis | null>(null);
const expanded = ref(new Set<string>());
const selectedPath = ref("");
const filter = ref("");
const previewUrl = ref("");
const featureOpen = ref("");
const extractOpen = ref(false),
  extracting = ref(false);
let generation = 0;

const all = computed(() => walk(roots.value));
const fileCount = computed(() => all.value.filter((e) => !e.directory).length);
const folderCount = computed(() => all.value.filter((e) => e.directory).length);
const selected = computed(() => all.value.find((e) => e.path === selectedPath.value) ?? null);
const kind = computed(() => (selected.value ? previewKind(selected.value) : "binary"));
const text = computed(() => (selected.value && kind.value === "text" ? textOf(selected.value) : ""));
const isManifest = computed(() => selected.value?.path === "manifest.xml");
const required = computed(() => analysis.value?.features.filter((f) => f.required).length ?? 0);
const optional = computed(() => (analysis.value?.features.length ?? 0) - required.value);
const objects = computed(() => objectCounts(all.value));
const objectTotal = computed(() => objects.value.reduce((n, [, count]) => n + count, 0));
const OBJECT_LABELS: Record<string, string> = {
  customrecordtype: "Custom record types",
  transactionbodycustomfield: "Transaction body fields",
  transactioncolumncustomfield: "Transaction column fields",
  entitycustomfield: "Entity fields",
  itemcustomfield: "Item fields",
  crmcustomfield: "CRM fields",
  othercustomfield: "Other fields",
  customlist: "Custom lists",
  savedsearch: "Saved searches",
  workflow: "Workflows",
  usereventscript: "User event scripts",
  clientscript: "Client scripts",
  suitelet: "Suitelets",
  restlet: "RESTlets",
  mapreducescript: "Map/reduce scripts",
  scheduledscript: "Scheduled scripts",
  workflowactionscript: "Workflow action scripts",
  massupdatescript: "Mass update scripts",
  portlet: "Portlets",
  bundleinstallationscript: "Bundle installation scripts",
  advancedpdftemplate: "Advanced PDF templates",
  transactionform: "Transaction forms",
  entryform: "Entry forms",
  role: "Roles",
  emailtemplate: "Email templates",
};
const objectLabel = (root: string) => OBJECT_LABELS[root] ?? root;
/** Bundle components with a script ID that have no Objects/<id>.xml in the project. */
const notInProject = computed(() => {
  if (!props.components || !roots.value.length) return null;
  const inProject = new Set(
    all.value
      .filter((e) => !e.directory && /^objects\//i.test(e.path) && extension(e.name) === "xml")
      .map((e) => e.name.replace(/\.xml$/i, "").toLowerCase()),
  );
  const ids = lookupIds(props.components).filter((id) => !/^customdeploy/i.test(id));
  return { checked: ids.length, missing: ids.filter((id) => !inProject.has(id.toLowerCase())) };
});

type TreeRow = { entry: ProjectEntry; depth: number };
const rows = computed<TreeRow[]>(() => {
  const q = filter.value.trim().toLowerCase();
  if (q)
    return all.value
      .filter((e) => e.path.toLowerCase().includes(q))
      .map((entry) => ({ entry, depth: 0 }));
  const out: TreeRow[] = [];
  const visit = (list: ProjectEntry[], depth: number) => {
    for (const entry of list) {
      out.push({ entry, depth });
      if (entry.directory && expanded.value.has(entry.path)) visit(entry.children, depth + 1);
    }
  };
  visit(roots.value, 0);
  return out;
});

async function load() {
  const mine = ++generation;
  loading.value = true;
  error.value = "";
  actionError.value = "";
  try {
    const answer = await props.request("bundle-sdf-archive", { bundleId: Number(props.bundle.bundleId) });
    if (mine !== generation) return;
    const { base64, ...state } = answer as SdfFileState & { base64: string };
    file.value = state;
    const entries = await readZip(fromBase64(String(base64 ?? "")));
    if (mine !== generation) return;
    const decoder = new TextDecoder();
    const textFiles = entries
      .filter((e) => !e.directory && !e.bytes.subarray(0, 4096).includes(0))
      .map((e) => ({ path: e.path, content: decoder.decode(e.bytes) }));
    const result = generateSdfManifest(textFiles, props.bundle.name || `Bundle ${props.bundle.bundleId}`);
    const project: ZipEntry[] = [
      ...entries.filter((e) => e.path.toLowerCase() !== "manifest.xml"),
      { path: "manifest.xml", directory: false, bytes: new TextEncoder().encode(result.xml) },
    ];
    analysis.value = result;
    roots.value = buildTree(project, new Set(["manifest.xml"]));
    expanded.value = new Set(walk(roots.value).filter((e) => e.directory).map((e) => e.path));
    const keep = selectedPath.value && walk(roots.value).some((e) => e.path === selectedPath.value);
    if (!keep) selectedPath.value = "manifest.xml";
  } catch (e) {
    if (mine === generation) error.value = message(e);
  } finally {
    if (mine === generation) loading.value = false;
  }
}
defineExpose({ reload: load });

watch(
  selected,
  (entry) => {
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = "";
    if (entry?.bytes && (kind.value === "image" || kind.value === "pdf"))
      previewUrl.value = URL.createObjectURL(new Blob([entry.bytes as BlobPart], { type: mimeOf(entry.name) }));
  },
);

function choose(entry: ProjectEntry) {
  if (entry.directory) {
    const next = new Set(expanded.value);
    next.has(entry.path) ? next.delete(entry.path) : next.add(entry.path);
    expanded.value = next;
  }
  selectedPath.value = entry.path;
}
function reveal(path: string) {
  const next = new Set(expanded.value);
  for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) next.add(path.slice(0, at));
  expanded.value = next;
  filter.value = "";
  selectedPath.value = path;
  featureOpen.value = "";
  void nextTick(() => treeEl.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function iconOf(entry: ProjectEntry) {
  if (entry.directory) return "folder";
  const ext = extension(entry.name);
  if (["js", "ts", "json", "cjs", "mjs"].includes(ext)) return "code";
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return "image";
  return "file";
}
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
async function copyFile(entry: ProjectEntry | null = selected.value) {
  if (!entry || !isText(entry)) return;
  try {
    await navigator.clipboard.writeText(textOf(entry));
    emit("notice", `${entry.name} copied`);
  } catch (e) {
    actionError.value = message(e);
  }
}
function downloadFile(entry: ProjectEntry | null = selected.value) {
  if (!entry?.bytes || entry.directory) return;
  save(new Blob([entry.bytes as BlobPart], { type: mimeOf(entry.name) }), entry.name);
}
const archiveName = computed(() => file.value?.fileName || `sdf_conversion_${props.bundle.bundleId}.zip`);
async function projectZip() {
  return writeZip(all.value.map((e) => ({ path: e.path, directory: e.directory, bytes: e.bytes ?? new Uint8Array() })));
}
async function downloadProject() {
  try {
    save(await projectZip(), archiveName.value);
    emit("notice", "SDF project downloaded with the generated manifest.xml");
  } catch (e) {
    actionError.value = message(e);
  }
}
async function extractTo(folder: string) {
  extractOpen.value = false;
  extracting.value = true;
  actionError.value = "";
  try {
    const zip = new Uint8Array(await (await projectZip()).arrayBuffer());
    const result = await fileApi<{ path: string; count: number }>("unzip-data", {
      destination: folder,
      name: archiveName.value.replace(/\.zip$/i, ""),
      base64: toBase64(zip),
    });
    emit("notice", `Extracted ${result.count} files to ${result.path}`);
  } catch (e) {
    actionError.value = message(e);
  } finally {
    extracting.value = false;
  }
}
function toggleFeature(id: string) {
  featureOpen.value = featureOpen.value === id ? "" : id;
}
const sourcePath = (source: string) => source.slice(0, source.indexOf(": ") < 0 ? source.length : source.indexOf(": "));
const sourceWhy = (source: string) => (source.includes(": ") ? source.slice(source.indexOf(": ") + 2) : "");
function outside(event: Event) {
  const target = event.target as HTMLElement | null;
  if (featureOpen.value && !target?.closest?.(".bn-feature")) featureOpen.value = "";
}

function moveRow(step: number) {
  const list = rows.value;
  if (!list.length) return;
  const index = list.findIndex((r) => r.entry.path === selectedPath.value);
  selectedPath.value = list[Math.max(0, Math.min(list.length - 1, index < 0 ? 0 : index + step))]!.entry.path;
  void nextTick(() => treeEl.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea, [contenteditable='true'], .cm-editor");
  if (event.key === "Escape" && (featureOpen.value || extractOpen.value)) {
    event.preventDefault();
    featureOpen.value = "";
    extractOpen.value = false;
    return;
  }
  if (event.key === "/" && !typing) {
    event.preventDefault();
    filterField.value?.focus();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "c") {
    event.preventDefault();
    void copyFile();
    return;
  }
  if (typing) {
    if (event.key === "Escape" && target?.closest(".bn-ex-filter")) {
      event.preventDefault();
      if (filter.value) filter.value = "";
      else treeEl.value?.focus();
    } else if (event.key === "ArrowDown" && target?.closest(".bn-ex-filter")) event.preventDefault(), treeEl.value?.focus();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const entry = selected.value;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") event.preventDefault(), moveRow(event.key === "ArrowDown" ? 1 : -1);
  else if (event.key === "ArrowRight" && entry?.directory) {
    event.preventDefault();
    if (!expanded.value.has(entry.path)) choose(entry);
    else if (entry.children[0]) selectedPath.value = entry.children[0].path;
  } else if (event.key === "ArrowLeft" && entry) {
    event.preventDefault();
    if (entry.directory && expanded.value.has(entry.path)) choose(entry);
    else if (entry.path.includes("/")) selectedPath.value = entry.path.slice(0, entry.path.lastIndexOf("/"));
  } else if (event.key === "Enter" && entry?.directory) event.preventDefault(), choose(entry);
  else if (event.key.toLowerCase() === "d" && entry && !entry.directory) event.preventDefault(), downloadFile(entry);
}
onMounted(() => {
  void load();
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("orvane:guest-pointer-down", outside);
});
onBeforeUnmount(() => {
  generation++;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("orvane:guest-pointer-down", outside);
});
const pathParts = computed(() => {
  const path = selected.value?.path ?? "";
  const at = path.lastIndexOf("/");
  return at < 0 ? { dir: "", name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) };
});
</script>

<template>
  <div ref="root" class="bn-view bn-v-sdf" @keydown="key">
    <div v-if="loading && !roots.length" class="bn-state"><DnaLoader />Unpacking the SDF project…</div>
    <div v-else-if="error" class="bn-state bad" role="alert">
      <Icon name="alert" :size="16" />
      <strong>Could not open the SDF project</strong>
      <span>{{ error }}</span>
      <button type="button" class="bn-btn" @click="load">Try again</button>
    </div>
    <div v-else class="bn-cols-sdf">
      <section class="bn-explorer" aria-label="Project explorer">
        <div class="bn-ex-t"><strong>Project explorer</strong><span>· {{ formatBytes(file?.fileSize) }}</span></div>
        <label class="bn-fs bn-ex-filter">
          <Icon name="search" :size="12" />
          <input ref="filterField" v-model="filter" placeholder="Filter project files" aria-label="Filter project files" spellcheck="false" />
          <kbd v-if="!filter">/</kbd>
          <button v-else type="button" class="bn-x" aria-label="Clear filter" @click="filter = ''"><Icon name="close" :size="11" /></button>
        </label>
        <div ref="treeEl" class="bn-tree bn-scroll" tabindex="0" role="tree" aria-label="SDF project files">
          <div
            v-for="r in rows"
            :key="r.entry.path"
            class="bn-tr"
            :class="{ dir: r.entry.directory }"
            role="treeitem"
            :aria-selected="r.entry.path === selectedPath"
            :aria-expanded="r.entry.directory ? expanded.has(r.entry.path) : undefined"
            :title="r.entry.path"
            :style="{ paddingLeft: `${6 + r.depth * 16}px` }"
            @click="choose(r.entry)"
          >
            <span class="car"><Icon v-if="r.entry.directory && !filter" :name="expanded.has(r.entry.path) ? 'down' : 'right'" :size="11" /></span>
            <Icon class="ic" :name="iconOf(r.entry)" :size="13" />
            <span class="nm">{{ filter ? r.entry.path : r.entry.name }}</span>
            <span v-if="r.entry.generated" class="bn-tag generated">Generated</span>
            <span v-if="r.entry.directory" class="fsz">{{ r.entry.children.length }}</span>
            <template v-else>
              <span class="fsz">{{ formatBytes(r.entry.bytes?.byteLength ?? 0) }}</span>
              <span class="tra">
                <button type="button" class="bn-icon" title="Copy content" aria-label="Copy content" :disabled="!isText(r.entry)" @click.stop="copyFile(r.entry)"><Icon name="copy" :size="11" /></button>
                <button type="button" class="bn-icon" title="Download" aria-label="Download file" @click.stop="downloadFile(r.entry)"><Icon name="download" :size="11" /></button>
              </span>
            </template>
          </div>
          <p v-if="!rows.length" class="bn-note">No matching project files.</p>
        </div>
      </section>

      <section class="bn-preview" aria-label="File">
        <template v-if="selected && !selected.directory">
          <div class="bn-ftb">
            <span class="path"><Icon :name="iconOf(selected)" :size="13" /><span class="dirp">{{ pathParts.dir }}</span>{{ pathParts.name }}</span>
            <span v-if="selected.generated" class="bn-tag generated">Generated</span>
            <span class="bn-sp" />
            <span class="fsz">{{ formatBytes(selected.bytes?.byteLength ?? 0) }}</span>
            <button type="button" class="bn-btn ghost" title="Copy content · Ctrl+Shift+C" :disabled="!isText(selected)" @click="copyFile()"><Icon name="copy" :size="13" />Copy</button>
            <button type="button" class="bn-btn ghost" title="Download this file · D" @click="downloadFile()"><Icon name="download" :size="13" />Download</button>
          </div>
          <div v-if="isManifest && analysis" class="bn-man">
            <div class="bn-man-t">
              <Icon name="file" :size="13" />Generated from the unpacked project using SuiteCloud 2025.2 feature metadata.
              <span class="bn-cnt req">{{ required }} required</span><span class="bn-cnt opt">{{ optional }} optional</span>
            </div>
            <div v-if="analysis.features.length" class="bn-pills" aria-label="Detected feature dependencies">
              <span v-for="f in analysis.features" :key="f.id" class="bn-feature">
                <button
                  type="button"
                  class="bn-pill"
                  :class="f.required ? 'req' : 'opt'"
                  :aria-expanded="featureOpen === f.id"
                  :title="f.sources.join('\n')"
                  @click="toggleFeature(f.id)"
                >
                  <Icon :name="f.required ? 'lock' : 'eye'" :size="11" />{{ f.id }}<b>{{ f.sources.length }}</b>
                </button>
                <div v-if="featureOpen === f.id" class="bn-pop bn-src select-popover" role="listbox" :aria-label="`Files that need ${f.id}`">
                  <div class="bn-pop-label">{{ f.required ? "Needed by" : "Used by" }}</div>
                  <button
                    v-for="s in f.sources"
                    :key="s"
                    type="button"
                    class="bn-pop-item"
                    role="option"
                    :title="s"
                    @click="reveal(sourcePath(s))"
                  >
                    <Icon name="file" :size="12" /><span class="src-path">{{ sourcePath(s) }}</span><span class="src-why">{{ sourceWhy(s) }}</span>
                  </button>
                </div>
              </span>
            </div>
            <span v-else class="bn-tp">No feature dependencies were detected.</span>
            <span v-if="analysis.unreadableXmlFiles.length" class="bn-warnl" :title="analysis.unreadableXmlFiles.join('\n')">
              <Icon name="alert" :size="12" />{{ analysis.unreadableXmlFiles.length }} malformed XML file{{ analysis.unreadableXmlFiles.length === 1 ? "" : "s" }} could not be analyzed.
            </span>
          </div>
          <div v-if="kind === 'text'" class="bn-code">
            <NetSuiteFileEditor :key="selected.path" :model-value="text" :name="selected.name" readonly />
          </div>
          <div v-else-if="kind === 'image' && previewUrl" class="bn-visual"><img :src="previewUrl" :alt="selected.name" /></div>
          <div v-else-if="kind === 'pdf' && previewUrl" class="bn-pdf"><iframe :src="previewUrl" :title="selected.name" /></div>
          <div v-else class="bn-state"><Icon name="file" :size="18" /><strong>{{ selected.name }}</strong><span>Binary file · {{ formatBytes(selected.bytes?.byteLength ?? 0) }}</span></div>
        </template>
        <div v-else class="bn-state"><Icon name="folder" :size="18" /><strong>{{ selected?.name || "Project" }}</strong><span>Choose a file to preview it.</span></div>
      </section>

      <aside class="bn-side" aria-label="SDF project">
        <div class="bn-ih">
          <strong>{{ archiveName }}</strong>
          <span class="bn-sub">SuiteBundles/SDF_Conversions<template v-if="file?.fileId"> · #{{ file.fileId }}</template></span>
          <div class="bn-ihacts bn-extract">
            <button type="button" class="bn-btn primary" title="Download the project as a ZIP, with the generated manifest.xml" @click="downloadProject">
              <Icon name="download" :size="13" />Download SDF
            </button>
            <button type="button" class="bn-btn" :disabled="extracting" title="Unpack the project into a local folder" :aria-expanded="extractOpen" @click="extractOpen = !extractOpen">
              <DnaLoader v-if="extracting" /><Icon v-else name="folder" :size="13" />Extract to folder…
            </button>
            <FolderBrowser v-if="extractOpen" @pick="extractTo" @close="extractOpen = false" />
          </div>
          <p v-if="actionError" class="bn-note bad" role="alert">{{ actionError }}</p>
        </div>
        <div class="bn-sec">
          <dl>
            <dt>Size</dt><dd>{{ formatBytes(file?.fileSize) }}</dd>
            <dt>Modified</dt><dd class="m">{{ file?.lastModified || "—" }}</dd>
            <dt>Contents</dt><dd>{{ folderCount }} folders · {{ fileCount }} files</dd>
          </dl>
        </div>
        <div class="bn-sec">
          <div class="bn-sh"><strong>Objects</strong><span>{{ objectTotal }}</span></div>
          <p v-if="!objects.length" class="bn-note">No SDF objects in Objects/.</p>
          <div v-else class="bn-objs">
            <div v-for="[name, count] in objects" :key="name" class="bn-obj"><span>{{ objectLabel(name) }}</span><span>{{ count }}</span></div>
          </div>
        </div>
        <div v-if="notInProject" class="bn-sec">
          <div class="bn-sh"><strong>Bundle vs project</strong></div>
          <template v-if="!notInProject.missing.length">
            <div class="bn-line"><i class="bn-dot on" />{{ notInProject.checked }} bundle objects checked</div>
            <div class="bn-line faint">Every one has its Objects/ XML in the project.</div>
          </template>
          <template v-else>
            <div class="bn-line"><i class="bn-dot warn" />{{ notInProject.missing.length }} of {{ notInProject.checked }} not in the project</div>
            <div v-for="id in notInProject.missing.slice(0, 8)" :key="id" class="bn-line faint bn-mono">{{ id }}</div>
            <div v-if="notInProject.missing.length > 8" class="bn-line faint">{{ notInProject.missing.length - 8 }} more…</div>
          </template>
        </div>
      </aside>
    </div>
    <footer class="bn-foot">
      <kbd>Esc</kbd> bundle <kbd>/</kbd> filter files <kbd>↑</kbd><kbd>↓</kbd> file <kbd>←</kbd><kbd>→</kbd> fold <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>C</kbd> copy <kbd>D</kbd> download
      <span class="bn-sp" />
      <span v-if="loading && roots.length" class="bn-loading"><DnaLoader />Reloading</span>
      <span v-else>Read-only · manifest.xml is generated, not in the archive</span>
    </footer>
  </div>
</template>

<style>
.ns-bundles .bn-cols-sdf {
  display: grid;
  grid-template-columns: 290px minmax(0, 1fr) 300px;
  min-height: 0;
}
.ns-bundles .bn-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 0;
  padding: 24px;
  color: var(--bn-faint);
  text-align: center;
}
.ns-bundles .bn-state strong {
  color: var(--bn-strong);
}
.ns-bundles .bn-state.bad {
  color: var(--bn-fail);
}
.ns-bundles .bn-explorer {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  min-height: 0;
  border-right: 1px solid var(--bn-line);
}
.ns-bundles .bn-ex-t {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px 6px;
  font-size: 12px;
}
.ns-bundles .bn-ex-t strong {
  color: var(--bn-strong);
  font-weight: 600;
}
.ns-bundles .bn-ex-t span {
  color: var(--bn-faint);
}
.ns-bundles .bn-ex-filter {
  margin: 0 10px 6px;
}
.ns-bundles .bn-tree {
  overflow: auto;
  padding: 0 6px 8px;
  outline: none;
}
.ns-bundles .bn-tr {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding-right: 6px;
  border-radius: 6px;
  font-size: 12px;
  white-space: nowrap;
  cursor: default;
}
.ns-bundles .bn-tr:hover {
  background: var(--bn-hover);
}
.ns-bundles .bn-tr[aria-selected="true"] {
  background: var(--bn-select);
  color: var(--bn-strong);
}
.ns-bundles .bn-tr .car {
  display: inline-grid;
  place-items: center;
  width: 12px;
  flex: none;
  color: var(--bn-accent);
}
.ns-bundles .bn-tr .ic {
  flex: none;
  color: var(--bn-accent);
}
.ns-bundles .bn-tr .nm {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-tr.dir .nm {
  color: var(--bn-strong);
  font-weight: 500;
}
.ns-bundles .bn-tr .fsz,
.ns-bundles .bn-ftb .fsz {
  margin-left: auto;
  font: 10.5px var(--bn-mono);
  color: var(--bn-faint);
  flex: none;
}
.ns-bundles .bn-tr .tra {
  display: none;
  gap: 1px;
  margin-left: auto;
}
.ns-bundles .bn-tr:hover .tra {
  display: flex;
}
.ns-bundles .bn-tr:hover .tra ~ .fsz,
.ns-bundles .bn-tr:not(.dir):hover .fsz {
  display: none;
}
.ns-bundles .bn-tr .tra .bn-icon {
  width: 20px;
  height: 20px;
}
.ns-bundles .bn-preview {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--bn-line);
}
.ns-bundles .bn-ftb {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--bn-line);
  min-width: 0;
}
.ns-bundles .bn-ftb .path {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font: 12px var(--bn-mono);
  color: var(--bn-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-ftb .path svg {
  flex: none;
  color: var(--bn-accent);
}
.ns-bundles .bn-ftb .dirp {
  color: var(--bn-faint);
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-man {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--bn-line);
  background: #f2f6f8;
}
.ns-bundles .bn-man-t {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--bn-muted);
}
.ns-bundles .bn-man-t svg {
  color: var(--bn-accent);
}
.ns-bundles .bn-cnt {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}
.ns-bundles .bn-cnt.req {
  background: #e1ebf1;
  color: var(--bn-run);
}
.ns-bundles .bn-cnt.opt {
  background: #eaeff2;
  color: var(--bn-muted);
}
.ns-bundles .bn-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.ns-bundles .bn-feature {
  position: relative;
}
.ns-bundles .bn-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 8px !important;
  border-radius: 7px;
  border: 1px solid transparent !important;
  font: 11.5px var(--bn-mono) !important;
  white-space: nowrap;
}
.ns-bundles .bn-pill.req {
  background: #e1ebf1 !important;
  color: var(--bn-run);
}
.ns-bundles .bn-pill.opt {
  background: var(--bn-raised) !important;
  border-color: var(--bn-line) !important;
  color: var(--bn-muted);
}
.ns-bundles .bn-pill b {
  font: 500 10.5px "Inter Variable", Inter, sans-serif;
  color: var(--bn-faint);
}
.ns-bundles .bn-pill[aria-expanded="true"] {
  box-shadow: 0 0 0 1.5px #9fb6c3;
}
.ns-bundles .bn-src {
  top: 30px;
  left: 0;
  width: 380px;
  max-height: 260px;
  overflow: auto;
}
.ns-bundles .bn-src .bn-pop-item {
  font: 11.5px var(--bn-mono);
  color: var(--bn-link);
}
.ns-bundles .bn-src .src-path {
  overflow: hidden;
  text-overflow: ellipsis;
}
.ns-bundles .bn-src .src-why {
  margin-left: auto;
  padding-left: 8px;
  font: 11px "Inter Variable", Inter, sans-serif;
  color: var(--bn-faint);
}
.ns-bundles .bn-warnl {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #8a6a33;
}
.ns-bundles .bn-code {
  min-height: 0;
  overflow: hidden;
  background: #fff;
}
.ns-bundles .bn-code > * {
  height: 100%;
}
.ns-bundles .bn-visual,
.ns-bundles .bn-pdf {
  display: grid;
  place-items: center;
  min-height: 0;
  padding: 16px;
  background: #fff;
}
.ns-bundles .bn-visual img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.ns-bundles .bn-pdf {
  padding: 0;
}
.ns-bundles .bn-pdf iframe {
  width: 100%;
  height: 100%;
  border: 0;
}
.ns-bundles .bn-extract {
  position: relative;
}
.ns-bundles .bn-extract .folder-browser {
  top: calc(100% + 6px);
  bottom: auto;
  right: 0;
  left: auto;
  width: 420px;
  max-width: none;
}
.ns-bundles .bn-objs {
  display: grid;
  gap: 1px;
}
.ns-bundles .bn-obj {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 12px;
}
.ns-bundles .bn-obj:hover {
  background: var(--bn-hover);
}
.ns-bundles .bn-obj span:last-child {
  color: var(--bn-strong);
  font-variant-numeric: tabular-nums;
}
</style>
