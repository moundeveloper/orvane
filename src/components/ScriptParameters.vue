<script setup lang="ts">
// A deployment's custscript parameters (Magic NetSuite's "Deployment
// Parameters"), opened inline under the deployment row so it is never cut off
// by the window (UI Maker "NetSuite records and page widget" → Parameters).
// Select fields pick from their choices by name; changed fields show a dot
// and revert; Ctrl+S saves, Esc closes, / filters.
import { computed, nextTick, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import CustomSelect from "./CustomSelect.vue";
import { copyText, message, type NetSuiteRequest, type Row } from "../netsuiteScripts";

const props = defineProps<{
  deployment: Row;
  request: NetSuiteRequest;
  /** The script's other deployments, for Copy to… */
  siblings?: Row[];
}>();
const emit = defineEmits<{ close: [] }>();
type Option = { value: string; text: string };
type Parameter = {
  id: string;
  label: string;
  type: string | null;
  value: unknown;
  text: string | null;
  help: string | null;
  options: Option[] | null;
  truncated: boolean;
  draft: string | boolean;
};
const panel = ref<HTMLElement>();
const filterField = ref<HTMLInputElement>();
const parameters = ref<Parameter[]>([]);
const loading = ref(true),
  saving = ref(false),
  error = ref(""),
  saved = ref(""),
  filter = ref(""),
  copyOpen = ref(false);
const kind = (p: { type: string | null }) => String(p.type).toLowerCase();
const checkbox = (p: Parameter) => kind(p) === "checkbox";
const long = (p: Parameter) => ["textarea", "longtext", "richtext", "clobtext"].includes(kind(p));
const select = (p: Parameter) => ["select", "multiselect"].includes(kind(p));
/** A single select with its choices known is picked by name; the rest are typed. */
const picker = (p: Parameter) => kind(p) === "select" && !!p.options?.length && !p.truncated;
const TYPE_LABELS: Record<string, string> = {
  text: "Free-Form Text",
  textarea: "Text Area",
  longtext: "Long Text",
  richtext: "Rich Text",
  clobtext: "Long Text",
  checkbox: "Checkbox",
  select: "List/Record",
  multiselect: "Multiple Select",
  integer: "Integer",
  float: "Decimal",
  currency: "Currency",
  percent: "Percent",
  date: "Date",
  datetime: "Date/Time",
  datetimetz: "Date/Time",
  email: "Email",
  url: "URL",
  password: "Password",
};
const typeLabel = (p: Parameter) => TYPE_LABELS[kind(p)] ?? (p.type || "");
function initial(p: { type: string | null; value: unknown }): string | boolean {
  if (String(p.type).toLowerCase() === "checkbox") return p.value === true || p.value === "T";
  if (Array.isArray(p.value)) return p.value.join(", ");
  return p.value === null || p.value === undefined ? "" : String(p.value);
}
const changed = computed(() => parameters.value.filter((p) => p.draft !== initial(p)));
const shown = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  if (!needle) return parameters.value;
  return parameters.value.filter((p) =>
    `${p.label} ${p.id} ${typeLabel(p)} ${p.draft} ${p.text ?? ""}`.toLowerCase().includes(needle),
  );
});
const others = computed(() =>
  (props.siblings ?? []).filter((d) => Number(d.primarykey) !== Number(props.deployment.primarykey)),
);
function choices(p: Parameter) {
  return [
    { value: "", label: "None" },
    ...(p.options ?? []).map((o) => ({ value: o.value, label: `${o.text} · #${o.value}` })),
  ];
}
/** What a select's current draft is called, when its choices are known. */
function choiceText(p: Parameter) {
  if (!select(p)) return "";
  const draft = String(p.draft);
  if (draft === String(initial(p))) return p.text ?? "";
  const names = draft
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((id) => p.options?.find((o) => o.value === id)?.text ?? `#${id}`);
  return names.join(", ");
}
function submitValue(p: Parameter) {
  if (checkbox(p)) return p.draft === true;
  const text = String(p.draft);
  if (kind(p) === "multiselect") return text.split(",").map((part) => part.trim()).filter(Boolean);
  if (["integer", "float", "currency", "percent"].includes(kind(p)) && text.trim() !== "") {
    const n = Number(text.replace(",", "."));
    if (Number.isFinite(n)) return n;
  }
  return text;
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const data = await props.request("deployment-parameters", {
      deploymentId: Number(props.deployment.primarykey),
    });
    parameters.value = ((data.parameters ?? []) as Row[]).map((p) => ({
      id: String(p.id),
      label: String(p.label || p.id),
      type: p.type ?? null,
      value: p.value,
      text: p.text ?? null,
      help: p.help ?? null,
      options: Array.isArray(p.options) ? (p.options as Option[]) : null,
      truncated: p.truncated === true,
      draft: initial({ type: p.type ?? null, value: p.value }),
    }));
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
async function saveTo(deploymentId: number, list: Parameter[]) {
  const values = Object.fromEntries(list.map((p) => [p.id, submitValue(p)]));
  await props.request("save-deployment-parameters", { deploymentId, values });
}
async function save() {
  if (saving.value || !changed.value.length) return;
  saving.value = true;
  error.value = "";
  try {
    const count = changed.value.length;
    await saveTo(Number(props.deployment.primarykey), changed.value);
    await load();
    saved.value = `${count} saved`;
  } catch (e) {
    error.value = message(e);
  } finally {
    saving.value = false;
  }
}
/** Put every value shown here (drafts included) on another deployment. */
async function copyTo(target: Row) {
  copyOpen.value = false;
  if (saving.value || !parameters.value.length) return;
  saving.value = true;
  error.value = "";
  try {
    await saveTo(Number(target.primarykey), parameters.value);
    saved.value = `Values copied to ${target.scriptid}`;
  } catch (e) {
    error.value = message(e);
  } finally {
    saving.value = false;
  }
}
async function copyJson() {
  const values = Object.fromEntries(parameters.value.map((p) => [p.id, submitValue(p)]));
  try {
    await copyText(JSON.stringify(values, null, 2));
    saved.value = "Copied as JSON";
  } catch (e) {
    error.value = message(e);
  }
}
function revert(p: Parameter) {
  p.draft = initial(p);
}
function cancel() {
  for (const p of parameters.value) revert(p);
  emit("close");
}
function key(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = !!target?.closest("input, textarea");
  if (event.key === "Escape") {
    if (event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (copyOpen.value) copyOpen.value = false;
    else if (target === filterField.value && filter.value) filter.value = "";
    else emit("close");
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    event.stopPropagation();
    void save();
  } else if (event.key === "/" && !typing) {
    event.preventDefault();
    event.stopPropagation();
    filterField.value?.focus();
  } else event.stopPropagation(); // The deployment table's own keys stay out of the fields.
}
function dismissCopy(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)) copyOpen.value = false;
}
onMounted(async () => {
  await load();
  await nextTick();
  panel.value
    ?.querySelector<HTMLElement>(".sp-grid input, .sp-grid textarea, .sp-grid button")
    ?.focus({ preventScroll: true });
  panel.value?.scrollIntoView({ block: "nearest" });
});
</script>

<template>
  <section
    ref="panel"
    class="script-parameters"
    role="region"
    :aria-label="`Parameters of ${deployment.scriptid}`"
    @keydown="key"
    @click.stop
    @dblclick.stop
  >
    <header class="sp-head">
      <strong>Parameters</strong>
      <span class="sp-count">{{
        loading && !parameters.length ? "Reading…" : `${parameters.length}${changed.length ? ` · ${changed.length} changed` : ""}`
      }}</span>
      <span class="sp-space" />
      <label v-if="parameters.length > 4" class="sp-filter">
        <Icon name="search" :size="12" />
        <input ref="filterField" v-model="filter" placeholder="Filter parameters" aria-label="Filter parameters" spellcheck="false" />
        <kbd v-if="!filter">/</kbd>
      </label>
      <button type="button" class="sp-btn" :disabled="!parameters.length" title="Copy the values as JSON" @click="copyJson">
        <Icon name="copy" :size="12" />Copy as JSON
      </button>
      <span v-if="others.length" class="sp-copy" @focusout="dismissCopy">
        <button
          type="button"
          class="sp-btn"
          :disabled="!parameters.length || saving"
          :aria-expanded="copyOpen"
          title="Save these values on another deployment of the script"
          @click="copyOpen = !copyOpen"
        >
          <Icon name="forward" :size="12" />Copy to…
        </button>
        <span v-if="copyOpen" class="select-popover sp-menu" role="menu">
          <button v-for="d in others" :key="String(d.primarykey)" type="button" role="menuitem" @click="copyTo(d)">
            {{ d.scriptid }}
          </button>
        </span>
      </span>
      <button type="button" class="sp-icon" aria-label="Close parameters" title="Close · Esc" @click="emit('close')">
        <Icon name="close" :size="12" />
      </button>
    </header>
    <p v-if="error" class="sp-note sp-error" role="alert">{{ error }}</p>
    <p v-if="!loading && !error && !parameters.length" class="sp-note">
      This deployment has no <code>custscript</code> parameters.
    </p>
    <p v-else-if="parameters.length && !shown.length" class="sp-note">No parameter matches “{{ filter }}”.</p>
    <!-- A failed save keeps the edited fields so it can be retried. -->
    <div v-if="shown.length" class="sp-grid">
      <div
        v-for="p in shown"
        :key="p.id"
        class="sp-field"
        :class="{ edited: p.draft !== initial(p), wide: long(p) }"
      >
        <div class="sp-label">
          <i v-if="p.draft !== initial(p)" class="sp-changed" title="Changed" />
          <b :title="p.label">{{ p.label }}</b>
          <code :title="p.id">{{ p.id }}</code>
          <span class="sp-type">{{ typeLabel(p) }}</span>
        </div>
        <div class="sp-control">
          <button
            v-if="checkbox(p)"
            type="button"
            class="sp-toggle"
            role="switch"
            :aria-checked="p.draft === true"
            :aria-label="p.label"
            @click="p.draft = p.draft !== true"
          ><i />{{ p.draft === true ? "Yes" : "No" }}</button>
          <CustomSelect
            v-else-if="picker(p)"
            v-model="(p.draft as string)"
            class="sp-select"
            :options="choices(p)"
            :aria-label="p.label"
            search-label="Search choices"
          />
          <textarea v-else-if="long(p)" v-model="(p.draft as string)" rows="3" spellcheck="false" :aria-label="p.label" />
          <input v-else v-model="(p.draft as string)" spellcheck="false" :aria-label="p.label" />
          <button
            v-if="p.draft !== initial(p)"
            type="button"
            class="sp-icon"
            :title="`Revert to ${initial(p) === '' ? 'empty' : String(initial(p))}`"
            :aria-label="`Revert ${p.label}`"
            @click="revert(p)"
          >
            <Icon name="undo" :size="12" />
          </button>
        </div>
        <small v-if="select(p) && !picker(p) && choiceText(p)" class="sp-hint">{{ choiceText(p) }}</small>
        <small v-if="p.draft !== initial(p) && !checkbox(p)" class="sp-hint">Was {{ initial(p) === "" ? "empty" : (select(p) && p.text) || initial(p) }}</small>
        <small v-if="p.help" class="sp-hint sp-help" :title="p.help">{{ p.help }}</small>
      </div>
    </div>
    <footer class="sp-foot">
      <span class="sp-msg">
        <template v-if="saving">Saving…</template>
        <template v-else-if="changed.length"><b>{{ changed.length }} change{{ changed.length === 1 ? "" : "s" }}</b> · {{ changed.map((p) => p.label).join(", ") }}</template>
        <template v-else>{{ saved }}</template>
      </span>
      <span class="sp-keys"><kbd>Tab</kbd> next field <kbd>Esc</kbd> close</span>
      <button type="button" class="sp-btn" @click="cancel">Cancel</button>
      <button type="button" class="sp-btn sp-primary" :disabled="!changed.length || saving" @click="save">
        Save <kbd>Ctrl S</kbd>
      </button>
    </footer>
  </section>
</template>

<style scoped>
.script-parameters {
  container-type: inline-size;
  margin: 2px 0 6px;
  border: 1px solid #dbe5eb;
  border-radius: 9px;
  background: #fbfcfd;
  color: #455968;
  font-size: 12px;
  cursor: default;
}
.sp-head,
.sp-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 6px 8px 6px 12px;
}
.sp-head {
  border-bottom: 1px solid #e3eaee;
}
.sp-head strong {
  color: #273f50;
  font-size: 12.5px;
  font-weight: 600;
}
.sp-count {
  color: #8296a2;
  font-size: 11.5px;
  white-space: nowrap;
}
.sp-space {
  flex: 1;
}
.sp-filter {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 180px;
  min-width: 90px;
  height: 26px;
  padding: 0 7px;
  border: 1px solid #dbe5eb;
  border-radius: 7px;
  background: #fff;
  color: #8296a2;
}
.sp-filter:focus-within {
  border-color: #7b97a7;
}
.sp-filter input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  color: #273f50;
  font: inherit;
}
.sp-copy {
  position: relative;
}
.sp-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 5;
  display: grid;
  min-width: 220px;
  max-height: 220px;
  padding: 5px;
  border: 1px solid #d3dee5;
  border-radius: 10px;
  background: #fbfcfd;
  box-shadow: 0 1px 2px #263f5514, 0 12px 30px #263f5526;
}
.sp-menu button {
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: #273f50;
  font: 11.5px "Cascadia Code", Consolas, monospace;
  text-align: left;
  white-space: nowrap;
}
.sp-menu button:hover,
.sp-menu button:focus-visible {
  background: #e4edf2;
  outline: none;
}
.sp-note {
  margin: 0;
  padding: 10px 12px;
  color: #5d7381;
}
.sp-note code {
  font: 11px "Cascadia Code", Consolas, monospace;
}
.sp-error {
  color: #8c4637;
  white-space: pre-wrap;
}
.sp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 14px;
  padding: 6px 6px 8px;
}
@container (max-width: 560px) {
  .sp-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .sp-keys,
  .sp-filter {
    display: none !important;
  }
}
.sp-field {
  display: grid;
  gap: 3px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 8px;
}
.sp-field:hover {
  background: #f1f5f7;
}
.sp-field.edited {
  background: #eef3f6;
}
.sp-field.wide {
  grid-column: 1 / -1;
}
.sp-label {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.sp-label b {
  flex: none;
  max-width: 60%;
  overflow: hidden;
  color: #5d7381;
  font-size: 11.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-label code {
  min-width: 0;
  overflow: hidden;
  color: #8296a2;
  font: 10.5px "Cascadia Code", Consolas, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-type {
  flex: none;
  margin-left: auto;
  color: #8296a2;
  font-size: 10.5px;
  white-space: nowrap;
}
.sp-changed {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #365f78;
}
.sp-control {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.sp-control input,
.sp-control textarea {
  flex: 1;
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid #dbe5eb;
  border-radius: 7px;
  background: #fff;
  color: #273f50;
  font: 12px "Cascadia Code", Consolas, monospace;
  resize: vertical;
}
.sp-control input {
  height: 28px;
}
.sp-control input:focus,
.sp-control textarea:focus {
  outline: none;
  border-color: #7b97a7;
  box-shadow: 0 0 0 3px #6f89981a;
}
.sp-select {
  flex: 1;
  min-width: 0;
}
.sp-hint {
  overflow: hidden;
  color: #8296a2;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-help {
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.sp-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0;
  border: 0;
  background: none;
  color: #273f50;
  font-size: 12px;
}
.sp-toggle i {
  position: relative;
  width: 28px;
  height: 16px;
  border-radius: 9px;
  background: #c5d1d8;
  transition: background 120ms ease-out;
}
.sp-toggle i::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms ease-out;
}
.sp-toggle[aria-checked="true"] i {
  background: #365f78;
}
.sp-toggle[aria-checked="true"] i::after {
  transform: translateX(12px);
}
.sp-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: #6f8998;
}
.sp-icon:hover {
  background: #eef3f6;
}
.sp-foot {
  border-top: 1px solid #e3eaee;
  background: #f4f7f9;
  border-radius: 0 0 9px 9px;
}
.sp-msg {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: #8296a2;
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sp-msg b {
  color: #273f50;
  font-weight: 500;
}
.sp-keys {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #8296a2;
  font-size: 11px;
  white-space: nowrap;
}
.sp-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: #455968;
  font-size: 12px;
  white-space: nowrap;
}
.sp-btn:hover:not(:disabled) {
  background: #eef3f6;
}
.sp-primary {
  border-color: #365f78;
  background: #365f78;
  color: #fff;
}
.sp-primary:hover:not(:disabled) {
  background: #2f556c;
}
.sp-btn:disabled {
  opacity: 0.5;
}
kbd {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid #d6e0e6;
  border-bottom-width: 2px;
  border-radius: 4px;
  background: #fbfcfd;
  color: #5d7381;
  font: 10.5px/1 "Cascadia Code", Consolas, monospace;
}
.sp-primary kbd {
  border-color: #ffffff40;
  background: #ffffff26;
  color: #fff;
}
@media (prefers-reduced-motion: reduce) {
  .sp-toggle i,
  .sp-toggle i::after {
    transition: none;
  }
}
</style>
