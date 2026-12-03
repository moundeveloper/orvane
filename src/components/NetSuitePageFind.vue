<script setup lang="ts">
// NetSuite search over a NetSuite Browser tab (Ctrl+M, Magic NetSuite's page
// palette): scripts, bundles, custom records and record types, plus what runs
// on the record the tab shows. Tab on a record type finds its records (Magic's
// Record Find). Orvane draws it over the page; nothing is injected into
// NetSuite. UI Maker "NetSuite records and page widget" → Page widget, Record find.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import Icon from "./Icon.vue";
import DnaLoader from "./DnaLoader.vue";
import { message, typeLabel, type Row } from "../netsuiteScripts";
import {
  firstWorking,
  formatAmount,
  loadBundles,
  loadRecordTypes,
  rowLabel,
  rowMeta,
  searchQueries,
  shortDate,
  sqlText,
  type RecordType,
} from "../netsuiteRecords";
import type { Bundle } from "../netsuiteBundles";
import { accountOf, workspaceCall } from "../netsuiteWorkspace";

const props = defineProps<{
  /** The tab's NetSuite account address, e.g. https://4027610-sb1.app.netsuite.com */
  origin: string;
  /** The tab's address (a Suitelet page can be saved from it). */
  url: string;
  /** What the tab shows, read from the page (nlapiGetRecordType / nlapiGetRecordId). */
  context: { type: string | null; id: number | null; title: string } | null;
  /** Loads a NetSuite page in this tab. */
  navigate: (url: string) => void;
}>();
const emit = defineEmits<{ close: [] }>();

type Scope = "all" | "scripts" | "suitelets" | "bundles" | "custom" | "records";
const SCOPES: { id: Scope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "scripts", label: "Scripts" },
  { id: "suitelets", label: "Suitelets" },
  { id: "bundles", label: "Bundles" },
  { id: "custom", label: "Custom records" },
  { id: "records", label: "Records" },
];
type Item =
  | { kind: "page-script"; row: Row }
  | { kind: "script"; row: Row }
  | { kind: "bundle"; bundle: Bundle }
  | { kind: "custom"; row: Row }
  | { kind: "type"; type: RecordType }
  | { kind: "record"; row: Row }
  | { kind: "this-suitelet" }
  | { kind: "saved-suitelet"; saved: SavedSuitelet }
  | { kind: "suitelet"; row: Row }
  | { kind: "global"; row: GlobalRow };
/** One hit of NetSuite's Global Search (the search box at the top of NetSuite). */
type GlobalRow = { id: number; recordType: string; name: string; type: string; info1: string; info2: string };
/** A Suitelet saved for this account (workspace.sqlite, like Magic NetSuite's starred Suitelets). */
type SavedSuitelet = { url: string; name: string; script: string; deploy: string; savedAt: number };
const SUITELET_PATH = "/app/site/hosting/scriptlet.nl";
/** A Suitelet address as the store keeps it: no session parameters, sorted, no hash. */
function suiteletKey(raw: string) {
  try {
    const url = new URL(raw);
    if (url.pathname !== SUITELET_PATH || !url.searchParams.get("script") || !url.searchParams.get("deploy")) return null;
    for (const key of [...url.searchParams.keys()])
      if (/token|session|password|secret|auth|^ns-at$|^h$|^compid$|^whence$/i.test(key)) url.searchParams.delete(key);
    url.hash = "";
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}

const desktop = (window as unknown as {
  orvaneDesktop?: {
    netsuite?: {
      run(id: string, operation: string, args?: Record<string, unknown>): Promise<Row>;
      openPage?(origin: string, url: string, background?: boolean): Promise<void>;
    };
  };
}).orvaneDesktop?.netsuite;
const request = async (op: string, args: Record<string, unknown> = {}) => {
  if (!desktop) throw Error("NetSuite search needs Orvane Desktop.");
  try {
    return await desktop.run(props.origin, op, args);
  } catch (e) {
    throw Error(message(e).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ""));
  }
};

const root = ref<HTMLElement>();
const input = ref<HTMLInputElement>();
const results = ref<HTMLElement>();
const query = ref(""),
  scope = ref<Scope>("all"),
  active = ref(0),
  error = ref(""),
  searching = ref(false);
const types = shallowRef<RecordType[]>([]),
  bundles = shallowRef<Bundle[]>([]),
  pageScripts = shallowRef<Row[]>([]),
  scripts = shallowRef<Row[]>([]),
  customs = shallowRef<Row[]>([]),
  suitelets = shallowRef<Row[]>([]),
  saved = shallowRef<SavedSuitelet[]>([]),
  globals = shallowRef<GlobalRow[]>([]);
/** Global Search needs a few letters to be useful; it runs beside the other reads. */
const GLOBAL_MIN = 3;
async function globalSearch(keywords: string): Promise<GlobalRow[]> {
  const data = await request("global-search", { keywords });
  return (data.rows ?? []) as GlobalRow[];
}
const deploymentUrl = (row: Row) => `${props.origin}${SUITELET_PATH}?script=${Number(row.script)}&deploy=${Number(row.deploy)}`;
const thisSuitelet = computed(() => (props.url.startsWith(props.origin + "/") ? suiteletKey(props.url) : null));
const savedByUrl = computed(() => new Map(saved.value.map((s) => [s.url, s])));
function savedOf(item: Item) {
  if (item.kind === "saved-suitelet") return item.saved;
  if (item.kind === "this-suitelet") return thisSuitelet.value ? savedByUrl.value.get(thisSuitelet.value) : undefined;
  if (item.kind === "suitelet") return savedByUrl.value.get(suiteletKey(deploymentUrl(item.row)) ?? "");
  return undefined;
}
const isSuitelet = (item: Item | undefined): boolean =>
  !!item && (item.kind === "this-suitelet" || item.kind === "saved-suitelet" || item.kind === "suitelet");

/* ---------- Record find (a record type committed with Tab) ---------- */
const findType = ref<RecordType | null>(null),
  records = shallowRef<Row[]>([]),
  checked = ref(new Set<number>()),
  recordTotal = ref(0);

const pageType = computed(() => {
  const id = props.context?.type?.toLowerCase();
  return id ? types.value.find((t) => t.id === id) ?? { id, name: id, custom: false } : null;
});
const needle = computed(() => query.value.trim().toLowerCase());
const limit = (s: Scope) => (scope.value === "all" ? (s === "records" ? 4 : 5) : 30);
const rank = (name: string, id: string) => {
  const q = needle.value;
  const n = name.toLowerCase();
  return n === q || id === q ? 0 : n.startsWith(q) || id.startsWith(q) ? 1 : 2;
};
const sections = computed<{ label: string; detail?: string; items: Item[] }[]>(() => {
  if (findType.value) return [{ label: findType.value.name, detail: recordTotal.value ? `newest first · ${recordTotal.value.toLocaleString()} match${recordTotal.value === 1 ? "" : "es"}` : "", items: records.value.map((row) => ({ kind: "record", row }) as Item) }];
  const q = needle.value;
  const out: { label: string; detail?: string; items: Item[] }[] = [];
  const want = (s: Scope) => scope.value === "all" || scope.value === s;
  if (pageType.value && want("scripts")) {
    const list = pageScripts.value.filter((r) => !q || `${r.name} ${r.scriptid} ${r.deployment}`.toLowerCase().includes(q));
    if (list.length)
      out.push({
        label: "On this page",
        detail: `${props.context?.title || pageType.value.name}${props.context?.id ? ` · #${props.context.id}` : ""} · ${pageType.value.id}`,
        items: list.slice(0, scope.value === "all" ? 4 : 30).map((row) => ({ kind: "page-script", row })),
      });
  }
  if (want("suitelets")) {
    if (!q && thisSuitelet.value) out.push({ label: "This Suitelet", items: [{ kind: "this-suitelet" }] });
    const list = savedSuitelets.value;
    if (list.length)
      out.push({ label: "Saved Suitelets", items: list.slice(0, scope.value === "all" ? (q ? 5 : 8) : 50).map((s) => ({ kind: "saved-suitelet", saved: s }) as Item) });
  }
  if (!q) return out;
  if (want("scripts") && scripts.value.length) out.push({ label: "Scripts", items: scripts.value.slice(0, limit("scripts")).map((row) => ({ kind: "script", row })) });
  if (want("suitelets") && deployments.value.length)
    out.push({ label: "Suitelet deployments", items: deployments.value.slice(0, limit("suitelets")).map((row) => ({ kind: "suitelet", row }) as Item) });
  if (want("bundles")) {
    const list = bundles.value
      .filter((b) => `${b.name} ${b.bundleId} ${b.appId}`.toLowerCase().includes(q))
      .sort((a, b) => rank(a.name, a.bundleId) - rank(b.name, b.bundleId));
    if (list.length) out.push({ label: "Bundles", items: list.slice(0, limit("bundles")).map((bundle) => ({ kind: "bundle", bundle })) });
  }
  if (want("custom") && customs.value.length) out.push({ label: "Custom records", items: customs.value.slice(0, limit("custom")).map((row) => ({ kind: "custom", row })) });
  if (want("records")) {
    const list = types.value
      .filter((t) => `${t.name} ${t.id}`.toLowerCase().includes(q))
      .sort((a, b) => rank(a.name, a.id) - rank(b.name, b.id) || a.name.localeCompare(b.name));
    if (list.length) out.push({ label: "Records", items: list.slice(0, limit("records")).map((type) => ({ kind: "type", type })) });
    if (globals.value.length)
      out.push({ label: "NetSuite global search", detail: "any record by its name or number", items: globals.value.slice(0, scope.value === "all" ? 6 : 50).map((row) => ({ kind: "global", row }) as Item) });
  }
  return out;
});
const savedSuitelets = computed(() => {
  const q = needle.value;
  return q ? saved.value.filter((s) => `${s.name} ${s.script} ${s.deploy} ${s.url}`.toLowerCase().includes(q)) : saved.value;
});
/** Deployments found by the search that are not saved as they are. */
const deployments = computed(() => suitelets.value.filter((row) => !savedByUrl.value.has(suiteletKey(deploymentUrl(row)) ?? "")));
const flat = computed(() => sections.value.flatMap((s) => s.items));
const counts = computed(() => {
  const q = needle.value;
  if (!q) return {} as Record<Scope, number>;
  return {
    scripts: scripts.value.length,
    suitelets: savedSuitelets.value.length + deployments.value.length,
    bundles: bundles.value.filter((b) => `${b.name} ${b.bundleId} ${b.appId}`.toLowerCase().includes(q)).length,
    custom: customs.value.length,
    records: types.value.filter((t) => `${t.name} ${t.id}`.toLowerCase().includes(q)).length + globals.value.length,
  } as Record<Scope, number>;
});
const current = computed(() => flat.value[active.value]);

/* ---------- Reads ---------- */
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchGeneration = 0;
async function search() {
  const mine = ++searchGeneration;
  const q = query.value.trim();
  error.value = "";
  if (findType.value) {
    searching.value = true;
    const kind = findType.value.id;
    const global = q.length >= GLOBAL_MIN ? globalSearch(q).catch(() => [] as GlobalRow[]) : Promise.resolve([] as GlobalRow[]);
    try {
      const { page } = await firstWorking(request, searchQueries(kind, q));
      if (mine !== searchGeneration) return;
      records.value = ((page.rows ?? []) as Row[]).slice(0, 30);
      recordTotal.value = Number(page.totalCount ?? records.value.length);
    } catch (e) {
      if (mine === searchGeneration) (records.value = []), (error.value = message(e));
    } finally {
      if (mine === searchGeneration) searching.value = false;
    }
    // Global Search also finds records by fields the query above does not read.
    const hits = (await global).filter((r) => r.recordType === kind);
    if (mine !== searchGeneration || !hits.length) return;
    const seen = new Set(records.value.map((r) => Number(r.id)));
    const extra = hits.filter((r) => !seen.has(r.id)).map((r) => ({ id: r.id, tranid: r.name, entity: r.info1 }) as Row);
    if (extra.length) {
      records.value = [...records.value, ...extra].slice(0, 40);
      error.value = "";
    }
    return;
  }
  if (q.length < 2) {
    scripts.value = [];
    customs.value = [];
    suitelets.value = [];
    globals.value = [];
    searching.value = false;
    return;
  }
  // Global Search answers on its own: a slow first call never holds the other sections.
  if (q.length >= GLOBAL_MIN)
    void globalSearch(q)
      .then((rows) => mine === searchGeneration && (globals.value = rows))
      .catch(() => mine === searchGeneration && (globals.value = []));
  else globals.value = [];
  searching.value = true;
  const like = `'%${sqlText(q.toLowerCase())}%'`;
  const number = /^\d+$/.test(q) ? Number(q) : null;
  const [s, c, d] = await Promise.allSettled([
    request("query", { sql: `SELECT s.id, s.name, s.scriptid, s.scripttype, BUILTIN.DF(s.scriptfile) AS scriptfile FROM script s WHERE LOWER(s.name) LIKE ${like} OR LOWER(s.scriptid) LIKE ${like} ORDER BY s.name`, offset: 0 }),
    request("query", { sql: `SELECT internalid, name, scriptid, description FROM customrecordtype WHERE isinactive = 'F' AND (LOWER(name) LIKE ${like} OR LOWER(scriptid) LIKE ${like}) ORDER BY name`, offset: 0 }),
    // Deployed Suitelets (Magic NetSuite's Suitelet discovery); deploymentid is scriptlet.nl's deploy number.
    request("query", {
      sql: `SELECT s.id AS script, s.name, s.scriptid, d.deploymentid AS deploy, d.scriptid AS deployment, d.status FROM scriptdeployment d INNER JOIN script s ON d.script = s.id WHERE s.scripttype = 'SCRIPTLET' AND d.isdeployed = 'T' AND (LOWER(s.name) LIKE ${like} OR LOWER(s.scriptid) LIKE ${like} OR LOWER(d.scriptid) LIKE ${like}${number === null ? "" : ` OR s.id = ${number} OR d.primarykey = ${number}`}) ORDER BY s.name, d.deploymentid`,
      offset: 0,
    }),
  ]);
  if (mine !== searchGeneration) return;
  scripts.value = s.status === "fulfilled" ? ((s.value.rows ?? []) as Row[]) : [];
  customs.value = c.status === "fulfilled" ? ((c.value.rows ?? []) as Row[]) : [];
  suitelets.value = d.status === "fulfilled" ? ((d.value.rows ?? []) as Row[]) : [];
  if (s.status === "rejected" && c.status === "rejected") error.value = message(s.reason);
  searching.value = false;
}
watch([query, findType], () => {
  active.value = 0;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void search(), findType.value ? 250 : 200);
});
watch(scope, () => (active.value = 0));
async function loadContext() {
  const type = props.context?.type;
  if (!type) return;
  try {
    const data = await request("record-deployments", { recordType: type });
    pageScripts.value = (data.rows ?? []) as Row[];
  } catch {
    /* "On this page" is a bonus; the search works without it. */
  }
}

/* ---------- Opening ---------- */
const scriptUrl = (id: unknown) => `${props.origin}/app/common/scripting/script.nl?id=${Number(id)}`;
function bundleUrl(id: string) {
  const host = new URL(props.origin).hostname;
  const url = new URL(`${props.origin}/app/bundler/bundledetails.nl`);
  url.searchParams.set("selectedtab", "tab");
  url.searchParams.set("id", id);
  url.searchParams.set("sourcecompanyid", host.split(".")[0]!.replace(/-/g, "_").toUpperCase());
  url.searchParams.set("domain", host.includes("-sb") ? "SANDBOX" : "PRODUCTION");
  return url.href;
}
const customListUrl = (id: unknown) => `${props.origin}/app/common/custom/custrecordentrylist.nl?rectype=${Number(id)}`;
async function pageOf(item: Item): Promise<string> {
  if (item.kind === "this-suitelet") return props.url;
  if (item.kind === "saved-suitelet") return item.saved.url;
  if (item.kind === "suitelet") return deploymentUrl(item.row);
  if (item.kind === "global") {
    // Files have no N/url record address.
    if (item.row.recordType === "file") return `${props.origin}/app/common/media/mediaitem.nl?id=${item.row.id}`;
    const data = await request("record-urls", { kind: item.row.recordType, ids: [item.row.id] });
    return String((data.urls as string[])[0]);
  }
  if (item.kind === "script" || item.kind === "page-script") return scriptUrl(item.row.id);
  if (item.kind === "bundle") return bundleUrl(item.bundle.bundleId);
  if (item.kind === "custom") return customListUrl(item.row.internalid);
  if (item.kind === "type") {
    const custom = types.value.find((t) => t.id === item.type.id);
    if (custom?.typeId) return customListUrl(custom.typeId);
    throw Error(`Press Tab to find ${item.type.name} records.`);
  }
  const data = await request("record-urls", { kind: findType.value!.id, ids: [Number(item.row.id)] });
  return String((data.urls as string[])[0]);
}
/** Enter: the result in Orvane's NetSuite app; without one, its NetSuite page here. */
async function openInOrvane(item: Item) {
  const detail: Record<string, unknown> & { handled?: boolean } = { environment: props.origin };
  if (item.kind === "script" || item.kind === "page-script") Object.assign(detail, { app: "scripts", script: { id: Number(item.row.id), scriptid: String(item.row.scriptid).toLowerCase() } });
  else if (item.kind === "bundle") Object.assign(detail, { app: "bundles", bundle: item.bundle.bundleId });
  else if (item.kind === "custom") Object.assign(detail, { app: "customrecords", customType: String(item.row.scriptid).toLowerCase() });
  else if (item.kind === "type") Object.assign(detail, { app: "records", record: { type: item.type.id } });
  else if (item.kind === "record") Object.assign(detail, { app: "records", record: { type: findType.value!.id, id: Number(item.row.id) } });
  else if (item.kind === "global") Object.assign(detail, { app: "records", record: { type: item.row.recordType, id: item.row.id } });
  else return openHere(item);
  window.dispatchEvent(new CustomEvent("orvane:open-netsuite", { detail }));
  if (detail.handled) return emit("close");
  await openHere(item);
}
async function openHere(item: Item) {
  try {
    props.navigate(await pageOf(item));
    emit("close");
  } catch (e) {
    error.value = message(e);
  }
}
async function openInTab(item: Item) {
  try {
    await desktop?.openPage?.(props.origin, await pageOf(item), false);
    emit("close");
  } catch (e) {
    error.value = message(e);
  }
}
/** Record find: every ticked record (or the highlighted one) in its own tab. */
async function openRecords() {
  const ids = checked.value.size ? [...checked.value] : current.value?.kind === "record" ? [Number(current.value.row.id)] : [];
  if (!ids.length || !findType.value) return;
  try {
    const data = await request("record-urls", { kind: findType.value.id, ids });
    const urls = data.urls as string[];
    if (urls.length === 1) props.navigate(urls[0]!);
    else for (const url of urls) await desktop?.openPage?.(props.origin, url, true);
    emit("close");
  } catch (e) {
    error.value = message(e);
  }
}
/* ---------- Saved Suitelets ---------- */
const statusLabel = (status: unknown) => String(status ?? "").toLowerCase().replace(/^./, (c) => c.toUpperCase());
/** " · 2 parameters" when a saved Suitelet keeps its own page parameters. */
function suiteletParams(raw: string) {
  try {
    const n = [...new URL(raw).searchParams.keys()].filter((k) => k !== "script" && k !== "deploy").length;
    return n ? ` · ${n} parameter${n === 1 ? "" : "s"}` : "";
  } catch {
    return "";
  }
}
const account = computed(() => accountOf(props.origin));
async function loadSaved() {
  try {
    saved.value = await workspaceCall<SavedSuitelet[]>("suitelets", { account: account.value });
  } catch {
    /* Saved Suitelets are a bonus; the search works without them. */
  }
}
/** Ctrl+D or the star: save a Suitelet for this account, or remove it. */
async function toggleSaved(item: Item) {
  if (!isSuitelet(item)) return;
  const old = savedOf(item);
  error.value = "";
  try {
    if (old) await workspaceCall("remove-suitelet", { account: account.value, url: old.url });
    else {
      const name = item.kind === "suitelet" ? String(item.row.name) : props.context?.title?.trim() || "Suitelet";
      await workspaceCall("save-suitelet", { account: account.value, url: await pageOf(item), name: name.slice(0, 120) });
    }
    await loadSaved();
  } catch (e) {
    error.value = message(e);
  }
}
function commitType(type: RecordType) {
  findType.value = type;
  query.value = "";
  checked.value = new Set();
  records.value = [];
  void nextTick(() => input.value?.focus());
}
function clearType() {
  findType.value = null;
  query.value = "";
  checked.value = new Set();
  void nextTick(() => input.value?.focus());
}
function toggleCheck(row: Row) {
  const id = Number(row.id);
  const next = new Set(checked.value);
  next.has(id) ? next.delete(id) : next.add(id);
  checked.value = next;
}
function choose(item: Item, event?: MouseEvent | KeyboardEvent) {
  // Suitelets have no view in the NetSuite app: they open as their page.
  if (item.kind === "this-suitelet") return void toggleSaved(item);
  if (isSuitelet(item)) return void (event?.shiftKey ? openInTab(item) : openHere(item));
  // A Global Search hit is a record: its page here, like Record Find; Alt opens it in Records.
  if (item.kind === "global") return void (event?.altKey ? openInOrvane(item) : event?.shiftKey ? openInTab(item) : openHere(item));
  if (item.kind === "type" && !(event && (event.ctrlKey || event.metaKey))) {
    if (types.value.find((t) => t.id === item.type.id)?.custom && event?.shiftKey) return void openInTab(item);
    return commitType(item.type);
  }
  if (item.kind === "record" && !event?.altKey && !event?.ctrlKey) {
    if (event?.shiftKey) return toggleCheck(item.row);
    return void openRecords();
  }
  if (event?.ctrlKey || event?.metaKey) return void openHere(item);
  if (event?.shiftKey) return void openInTab(item);
  void openInOrvane(item);
}

/* ---------- Keys ---------- */
function scrollActive() {
  void nextTick(() => results.value?.querySelector('[aria-selected="true"], .pf-o.on')?.scrollIntoView({ block: "nearest" }));
}
function key(event: KeyboardEvent) {
  event.stopPropagation();
  if (event.key === "Escape") {
    event.preventDefault();
    if (findType.value) clearType();
    else emit("close");
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const n = flat.value.length;
    if (n) active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + n) % n;
    scrollActive();
  } else if (event.key === "Tab") {
    // Tab picks the highlighted record type, else the best matching one, so
    // typing "vendor bill" then Tab works without moving to it first. Focus
    // never leaves the search for the buttons below.
    event.preventDefault();
    if (event.shiftKey || findType.value) return;
    const pick = current.value?.kind === "type" ? current.value : flat.value.find((item) => item.kind === "type");
    if (pick?.kind === "type") commitType(pick.type);
  } else if (event.key === "Backspace" && findType.value && !query.value) {
    event.preventDefault();
    clearType();
  } else if (event.key === " " && event.shiftKey && current.value?.kind === "record") {
    event.preventDefault();
    toggleCheck(current.value.row);
  } else if (event.key === "Enter") {
    event.preventDefault();
    const item = current.value;
    if (!item) return;
    if (item.kind === "record" && event.altKey) return void openInOrvane(item);
    if (item.kind === "record") return void (event.shiftKey ? openInTab(item) : openRecords());
    choose(item, event);
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
    event.preventDefault();
    if (current.value && isSuitelet(current.value)) void toggleSaved(current.value);
  } else if (event.altKey && /^[1-6]$/.test(event.key) && !findType.value) {
    event.preventDefault();
    scope.value = SCOPES[Number(event.key) - 1]!.id;
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "m") {
    event.preventDefault();
    emit("close");
  }
}
// Outside presses close it, including a press in the page (the page keeps its click).
function outside(event: PointerEvent) {
  if (root.value && !event.composedPath().includes(root.value)) emit("close");
}
const guestDown = () => emit("close");
onMounted(() => {
  input.value?.focus();
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("orvane:guest-pointer-down", guestDown);
  void loadRecordTypes(props.origin, request).then((list) => (types.value = list)).catch(() => {});
  void loadBundles(props.origin, request).then((list) => (bundles.value = list)).catch(() => {});
  void loadContext();
  void loadSaved();
});
onBeforeUnmount(() => {
  clearTimeout(searchTimer);
  searchGeneration++;
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("orvane:guest-pointer-down", guestDown);
});
const placeholder = computed(() => (findType.value ? "Search by name, number or internal ID" : "Search scripts, Suitelets, bundles, custom records and records"));
const indexOf = (item: Item) => flat.value.indexOf(item);
</script>

<template>
  <div ref="root" class="netsuite-find" role="dialog" aria-label="NetSuite search" @keydown="key">
    <div class="pf-q">
      <Icon name="search" :size="15" />
      <button v-if="findType" type="button" class="pf-chip" title="Back to all results · Backspace" @click="clearType">
        {{ findType.name }}<Icon name="close" :size="10" />
      </button>
      <input
        ref="input"
        v-model="query"
        :placeholder="placeholder"
        aria-label="Search NetSuite"
        role="combobox"
        aria-autocomplete="list"
        aria-controls="netsuite-find-results"
        :aria-expanded="flat.length > 0"
        spellcheck="false"
        autocomplete="off"
      />
      <DnaLoader v-if="searching" />
      <kbd>Esc</kbd>
    </div>
    <div v-if="!findType" class="pf-scopes" role="toolbar" aria-label="Search in">
      <button
        v-for="(s, i) in SCOPES"
        :key="s.id"
        type="button"
        class="pf-sc"
        :aria-pressed="scope === s.id"
        :title="`${s.label} · Alt+${i + 1}`"
        @mousedown.prevent
        @click="scope = s.id"
      >{{ s.label }}<b v-if="s.id !== 'all' && counts[s.id]">{{ counts[s.id] }}</b></button>
    </div>
    <div id="netsuite-find-results" ref="results" class="pf-res" role="listbox" aria-label="Results">
      <template v-for="section in sections" :key="section.label">
        <div class="pf-lbl">{{ section.label }}<span v-if="section.detail"> · {{ section.detail }}</span></div>
        <template v-for="item in section.items" :key="JSON.stringify(item).slice(0, 120)">
          <div
            v-if="item.kind === 'record'"
            class="pf-o pf-rec"
            role="option"
            :aria-selected="indexOf(item) === active"
            @mousemove="active = indexOf(item)"
            @mousedown.prevent
            @click="choose(item, $event)"
          >
            <span class="pf-ck" :class="{ on: checked.has(Number(item.row.id)) }" title="Tick · Shift+Space" @click.stop="toggleCheck(item.row)"><Icon v-if="checked.has(Number(item.row.id))" name="check" :size="11" /></span>
            <span class="pf-tx"><b>{{ rowLabel(item.row) }}</b><span>{{ rowMeta(item.row) }}</span></span>
            <span class="pf-st">{{ String(item.row.status ?? "").replace(/^[^:]*:\s*/, "") }}</span>
            <span class="pf-amt">{{ formatAmount(item.row) }}</span>
            <span class="pf-dt">{{ shortDate(item.row.trandate ?? item.row.lastmodified) }}</span>
          </div>
          <div
            v-else
            class="pf-o"
            role="option"
            :aria-selected="indexOf(item) === active"
            @mousemove="active = indexOf(item)"
            @mousedown.prevent
            @click="choose(item, $event)"
          >
            <Icon
              :name="item.kind === 'bundle' ? 'archive' : item.kind === 'custom' ? 'layers' : item.kind === 'type' ? 'database' : item.kind === 'global' ? 'search' : isSuitelet(item) ? 'globe' : 'code'"
              :size="15"
            />
            <span v-if="item.kind === 'script' || item.kind === 'page-script'" class="pf-tx">
              <b>{{ item.row.name }}</b><span>{{ item.kind === "page-script" ? String(item.row.deployment).toLowerCase() : String(item.row.scriptid).toLowerCase() }}{{ item.row.scriptfile ? ` · ${item.row.scriptfile}` : "" }}</span>
            </span>
            <span v-else-if="item.kind === 'bundle'" class="pf-tx"><b>{{ item.bundle.name }}</b><span>Bundle {{ item.bundle.bundleId }} · v{{ item.bundle.version }} · {{ item.bundle.type === "installed" ? "Installed" : "Created" }}</span></span>
            <span v-else-if="item.kind === 'custom'" class="pf-tx"><b>{{ item.row.name }}</b><span>{{ String(item.row.scriptid).toLowerCase() }}</span></span>
            <span v-else-if="item.kind === 'type'" class="pf-tx"><b>{{ item.type.name }}</b><span>{{ item.type.id }} · find records</span></span>
            <span v-else-if="item.kind === 'this-suitelet'" class="pf-tx">
              <b>{{ savedOf(item)?.name || context?.title || "This Suitelet" }}</b><span>{{ savedOf(item) ? "Saved · Enter removes it" : "Enter saves this page, with its parameters" }}</span>
            </span>
            <span v-else-if="item.kind === 'saved-suitelet'" class="pf-tx">
              <b>{{ item.saved.name }}</b><span>Script {{ item.saved.script }} · deploy {{ item.saved.deploy }}{{ suiteletParams(item.saved.url) }}</span>
            </span>
            <span v-else-if="item.kind === 'global'" class="pf-tx">
              <b>{{ item.row.name || `#${item.row.id}` }}</b><span>{{ [item.row.info1, item.row.info2, `#${item.row.id}`].filter(Boolean).join(" · ") }}</span>
            </span>
            <span v-else-if="item.kind === 'suitelet'" class="pf-tx">
              <b>{{ item.row.name }}</b><span>{{ String(item.row.deployment).toLowerCase() }} · deploy {{ item.row.deploy }}</span>
            </span>
            <span class="pf-rt pf-meta">
              <template v-if="item.kind === 'script' || item.kind === 'page-script'">
                <i v-if="item.kind === 'page-script'" class="pf-dot" :class="{ on: item.row.isdeployed === 'T' }" />
                <span class="pf-tag">{{ typeLabel(item.row.scripttype) }}</span>
              </template>
              <template v-else-if="item.kind === 'type'"><kbd>Tab</kbd> find</template>
              <template v-else-if="item.kind === 'suitelet'"><span class="pf-tag">{{ statusLabel(item.row.status) }}</span></template>
              <template v-else-if="item.kind === 'global'"><span class="pf-tag">{{ item.row.type || item.row.recordType }}</span></template>
              <template v-else-if="!isSuitelet(item)">{{ item.kind === "bundle" ? "Bundles" : "Custom records" }}</template>
            </span>
            <span class="pf-rt pf-hint">
              <template v-if="item.kind === 'type'"><span class="pf-k"><kbd>Tab</kbd>find</span><span class="pf-k"><kbd>Ctrl</kbd><kbd>↵</kbd>page</span></template>
              <template v-else-if="item.kind === 'this-suitelet'"><span class="pf-k"><kbd>↵</kbd>{{ savedOf(item) ? "remove" : "save" }}</span></template>
              <template v-else-if="isSuitelet(item)"><span class="pf-k"><kbd>↵</kbd>open</span><span class="pf-k"><kbd>Shift</kbd><kbd>↵</kbd>new tab</span></template>
              <template v-else-if="item.kind === 'global'"><span class="pf-k"><kbd>↵</kbd>open</span><span class="pf-k"><kbd>Alt</kbd><kbd>↵</kbd>Records</span></template>
              <template v-else><span class="pf-k"><kbd>↵</kbd>Orvane</span><span class="pf-k"><kbd>Ctrl</kbd><kbd>↵</kbd>page</span></template>
            </span>
            <button
              v-if="isSuitelet(item)"
              type="button"
              class="pf-star"
              :class="{ on: !!savedOf(item) }"
              :aria-pressed="!!savedOf(item)"
              :aria-label="savedOf(item) ? 'Remove saved Suitelet' : 'Save Suitelet'"
              :title="`${savedOf(item) ? 'Remove saved Suitelet' : 'Save Suitelet'} · Ctrl+D`"
              @mousedown.prevent
              @click.stop="toggleSaved(item)"
            >
              <Icon name="star" :size="14" />
            </button>
          </div>
        </template>
      </template>
      <p v-if="error" class="pf-note pf-bad" role="alert">{{ error }}</p>
      <p v-else-if="!flat.length && !searching" class="pf-note">{{
        findType ? (query ? "No matches." : "Enter a name, number or internal ID.") : needle.length < 2 ? "Type to search scripts, Suitelets, bundles, custom records and record types." : "No results."
      }}</p>
    </div>
    <div class="pf-foot">
      <template v-if="findType">
        <span class="pf-k"><kbd>Shift</kbd><kbd>Space</kbd>tick</span>
        <span class="pf-k"><kbd>↵</kbd>open{{ checked.size > 1 ? ` ${checked.size} in tabs` : "" }}</span>
        <span class="pf-k"><kbd>Alt</kbd><kbd>↵</kbd>in Records</span>
        <span class="pf-k"><kbd>Shift</kbd><kbd>↵</kbd>new tab</span>
        <span class="pf-sp" />
        <button v-if="checked.size" type="button" class="pf-sel" title="Clear the ticks" @mousedown.prevent @click="checked = new Set()">{{ checked.size }} selected <Icon name="close" :size="10" /></button>
      </template>
      <template v-else>
        <span class="pf-k"><kbd>↑</kbd><kbd>↓</kbd>move</span>
        <span class="pf-k"><kbd>↵</kbd>open in Orvane</span>
        <span class="pf-k"><kbd>Ctrl</kbd><kbd>↵</kbd>NetSuite page</span>
        <span class="pf-k"><kbd>Shift</kbd><kbd>↵</kbd>new tab</span>
        <span class="pf-k"><kbd>Ctrl</kbd><kbd>D</kbd>save Suitelet</span>
        <span class="pf-k"><kbd>Alt</kbd><kbd>1</kbd>–<kbd>6</kbd>scope</span>

      </template>
    </div>
  </div>
</template>

<style scoped>
.netsuite-find {
  position: absolute;
  top: 56px;
  left: 50%;
  z-index: 6;
  width: min(960px, calc(100% - 32px));
  max-height: calc(100% - 72px);
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  overflow: hidden;
  border: 1px solid #d3dee5;
  border-radius: 12px;
  background: #fbfcfd;
  box-shadow: 0 1px 2px #263f5514, 0 18px 48px #263f5533;
  color: #455968;
  font: 13px/1.5 "Inter Variable", Inter, "Segoe UI", system-ui, sans-serif;
  transform: translateX(-50%);
  animation: netsuite-find-in 0.14s ease-out;
}
@keyframes netsuite-find-in {
  from {
    opacity: 0;
    transform: translate(-50%, -4px);
  }
}
.pf-q {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 46px;
  padding: 0 14px;
  border-bottom: 1px solid #e3eaee;
  color: #8296a2;
}
.pf-q input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  color: #273f50;
  font: inherit;
  font-size: 14px;
}
.pf-q input::placeholder {
  color: #8296a2;
}
.pf-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  max-width: 45%;
  padding: 0 6px 0 9px;
  border: 0;
  border-radius: 7px;
  background: #e6eef3;
  color: #385d76;
  font: 500 12.5px inherit;
  white-space: nowrap;
  cursor: pointer;
}
.pf-scopes {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 12px 6px;
}
.pf-sc {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: #5d7381;
  font: inherit;
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
}
.pf-sc:hover {
  background: #eef3f6;
}
.pf-sc[aria-pressed="true"] {
  background: #e4edf2;
  color: #273f50;
}
.pf-sc b {
  color: #8296a2;
  font-weight: 500;
}
.pf-res {
  min-height: 0;
  overflow: auto;
  padding: 0 6px 6px;
}
.pf-lbl {
  padding: 8px 8px 3px;
  color: #7a8f9b;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pf-lbl span {
  color: #8296a2;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0;
  text-transform: none;
}
.pf-o {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 8px;
  border-radius: 7px;
  color: #6f8998;
  cursor: default;
}
.pf-o[aria-selected="true"] {
  background: #e4edf2;
}
.pf-tx {
  min-width: 0;
}
.pf-tx b {
  display: block;
  overflow: hidden;
  color: #273f50;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pf-tx span {
  display: block;
  overflow: hidden;
  color: #8296a2;
  font: 11px/1.35 "Cascadia Code", Consolas, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pf-rt {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #8296a2;
  font-size: 11px;
  white-space: nowrap;
}
.pf-hint {
  display: none;
}
.pf-o[aria-selected="true"] .pf-hint {
  display: flex;
}
.pf-o[aria-selected="true"] .pf-meta {
  display: none;
}
.pf-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  background: #e6eef3;
  color: #385d76;
  font-size: 11px;
}
.pf-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #c5d1d8;
}
.pf-dot.on {
  background: #4f7d5f;
}
.pf-rec {
  grid-template-columns: 18px minmax(0, 1fr) 110px 120px 78px;
  height: auto;
  min-height: 40px;
  padding-block: 5px;
  font-size: 12px;
}
/* A record's vendor, reference and memo show in full, on up to two lines. */
.pf-rec .pf-tx span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: normal;
  overflow-wrap: anywhere;
}
.pf-rec .pf-tx span {
  font: 11.5px/1.35 inherit;
}
.pf-ck {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1.5px solid #b3c2cb;
  border-radius: 4px;
  background: #fff;
  color: #fff;
  cursor: pointer;
}
.pf-ck.on {
  border-color: #365f78;
  background: #365f78;
}
.pf-st {
  overflow: hidden;
  color: #5d7381;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pf-amt {
  color: #273f50;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
.pf-dt {
  color: #8296a2;
  text-align: right;
  white-space: nowrap;
}
.pf-note {
  margin: 0;
  padding: 12px 10px;
  color: #8296a2;
}
.pf-bad {
  color: #a0624f;
}
.pf-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  min-height: 32px;
  padding: 6px 12px;
  border-top: 1px solid #e3eaee;
  background: #f4f7f9;
  color: #8296a2;
  font-size: 11.5px;
  white-space: nowrap;
}
.pf-sp {
  flex: 1;
}
/* One hint: its keys, then its label. Never split across lines. */
.pf-k {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}
.pf-k kbd:last-of-type {
  margin-right: 3px;
}
.pf-hint {
  gap: 12px;
}
.pf-o:has(.pf-star) {
  grid-template-columns: 18px minmax(0, 1fr) auto auto;
}
.pf-star {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  margin-right: -4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #9aabb5;
  cursor: pointer;
}
.pf-star:hover {
  background: #e4edf2;
  color: #455968;
}
.pf-star.on {
  color: #ab842b;
}
.pf-star.on :deep(svg) {
  fill: currentColor;
}
.pf-sel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: #e4edf2;
  color: #273f50;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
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
@media (prefers-reduced-motion: reduce) {
  .netsuite-find {
    animation: none;
  }
}
</style>
