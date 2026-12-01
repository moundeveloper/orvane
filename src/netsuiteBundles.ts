// NetSuite bundles: the Setup > Bundles CSV exports (NetSuite has no
// SuiteScript API for bundles), shared by the NetSuite app's Bundles view
// and the orvane_netsuite_bundles MCP tool, plus the view's pure helpers
// (port of Magic NetSuite's bundleTools.ts).

export type BundleType = "installed" | "created";
export type Bundle = {
  name: string;
  bundleId: string;
  version: string;
  appId: string;
  abstract: string;
  createdBy: string;
  createdOn: string;
  lastUpdate: string;
  /** installed = SuiteApp marketplace or a third party (type I); created = built in this account (type S). */
  type: BundleType;
};
export type BundleComponent = {
  name: string;
  id: string;
  referencedBy: string;
  isLocked: boolean;
  category: string;
  subCategory: string;
};
/** The Convert to SDF Project button on the bundle details page. */
export type SdfConversionStatus = {
  buttonFound: boolean;
  disabled: boolean;
  canConvert: boolean;
  inProgress: boolean;
};
/** SuiteBundles/SDF_Conversions/sdf_conversion_<bundleId>.zip in the File Cabinet. */
export type SdfFileState = {
  exists: boolean;
  fileId: number | null;
  fileName: string;
  fileSize: number | null;
  /** "YYYY-MM-DD HH24:MI:SS" in the account time zone, or null when absent. */
  lastModified: string | null;
};

/** RFC 4180 CSV, including quoted commas, quotes and newlines. */
export function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") row.push(field), (field = "");
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((value) => value.trim() !== "")) rows.push(row.map((value) => value.trim()));
      (row = []), (field = "");
    } else field += char;
  }
  row.push(field);
  if (row.some((value) => value.trim() !== "")) rows.push(row.map((value) => value.trim()));
  return rows;
}

const BUNDLE_FIELDS: Record<string, keyof Bundle> = {
  Name: "name",
  "Bundle ID": "bundleId",
  Version: "version",
  "App ID": "appId",
  Abstract: "abstract",
  "Created By": "createdBy",
  "Created On": "createdOn",
  "Last Update": "lastUpdate",
};
export function parseBundleList(csv: string, type: BundleType): Bundle[] {
  const rows = parseCsv(csv);
  // NetSuite puts a title line above the header row.
  const header = rows.findIndex((row) => row.includes("Bundle ID"));
  if (header < 0) return [];
  const headers = rows[header]!;
  return rows
    .slice(header + 1)
    .map((values) => {
      const bundle: Record<string, string> = { type };
      headers.forEach((name, index) => {
        if (BUNDLE_FIELDS[name]) bundle[BUNDLE_FIELDS[name]] = values[index] ?? "";
      });
      return bundle as Bundle;
    })
    .filter((bundle) => bundle.bundleId);
}
export function parseBundleContents(csv: string): BundleComponent[] {
  const rows = parseCsv(csv).slice(1);
  const marker = (row?: string[]) => Boolean(row?.[0]) && !row?.[1] && !row?.[2] && !row?.[3];
  let category = "",
    subCategory = "";
  const components = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (marker(row)) {
      // A marker followed by data names a subcategory; one followed by another marker, a category.
      if (rows[i + 1] && !marker(rows[i + 1])) subCategory = row[0]!;
      else (category = row[0]!), (subCategory = "");
      continue;
    }
    const [name, id = "", referencedBy = "", locked = ""] = row;
    if (!name) continue;
    components.push({ name, id, referencedBy, isLocked: Boolean(locked), category, subCategory });
  }
  return components;
}

/** Bundle search like Magic's: name, bundle ID, abstract, app ID and creator. */
export function filterBundles(bundles: Bundle[], query: string, types: BundleType[]) {
  const q = query.trim().toLowerCase();
  return bundles.filter(
    (b) =>
      (!types.length || types.includes(b.type)) &&
      (!q ||
        [b.name, b.bundleId, b.abstract, b.appId, b.createdBy].some((value) =>
          String(value ?? "").toLowerCase().includes(q),
        )),
  );
}

export type BundleSortKey = Exclude<keyof Bundle, never>;
/** NetSuite dates in the account format (dd/mm/yyyy, m/d/yyyy…): sort by the parsed value when possible. */
function dateValue(text: string) {
  const parts = text.match(/\d+/g)?.map(Number);
  if (!parts || parts.length < 3) return NaN;
  const year = parts.find((p) => p > 999);
  if (!year) return NaN;
  const rest = parts.filter((p) => p !== year).slice(0, 2);
  // Day-first unless the first number cannot be a day.
  const [a = 1, b = 1] = rest;
  const [day, month] = a > 12 ? [a, b] : b > 12 ? [b, a] : [a, b];
  return year * 10000 + month * 100 + day;
}
export function sortBundles(bundles: Bundle[], key: BundleSortKey, descending: boolean) {
  const value = (b: Bundle) => {
    const raw = String(b[key] ?? "");
    if (key === "bundleId") return Number(raw) || 0;
    if (key === "createdOn" || key === "lastUpdate") return dateValue(raw);
    return raw.toLowerCase();
  };
  return [...bundles].sort((x, y) => {
    const a = value(x),
      b = value(y);
    const order =
      typeof a === "number" && typeof b === "number"
        ? (Number.isNaN(a) ? -Infinity : a) - (Number.isNaN(b) ? -Infinity : b)
        : String(a).localeCompare(String(b), undefined, { numeric: true });
    return descending ? -order : order;
  });
}

export type CategoryGroup = {
  category: string;
  total: number;
  subGroups: { subCategory: string; components: BundleComponent[] }[];
};
/** Category → subcategory groups in NetSuite's export order. */
export function groupComponents(components: BundleComponent[]): CategoryGroup[] {
  const grouped = new Map<string, Map<string, BundleComponent[]>>();
  for (const c of components) {
    const category = c.category || "Other";
    if (!grouped.has(category)) grouped.set(category, new Map());
    const sub = grouped.get(category)!;
    if (!sub.has(c.subCategory)) sub.set(c.subCategory, []);
    sub.get(c.subCategory)!.push(c);
  }
  return [...grouped].map(([category, sub]) => {
    const subGroups = [...sub].map(([subCategory, list]) => ({ subCategory, components: list }));
    return { category, subGroups, total: subGroups.reduce((n, g) => n + g.components.length, 0) };
  });
}

/** Account-object IDs the compare can look up, by the table that holds them. */
export const LOOKUP_TABLES: [RegExp, string][] = [
  [/^customscript_?/i, "script"],
  [/^customdeploy_?/i, "scriptdeployment"],
  [/^customrecord_?/i, "customrecordtype"],
  [/^(custbody|custcol|custentity|custitem|custevent|custitemnumber)_?/i, "customfield"],
  [/^custrecord_?/i, "customrecordcustomfield"],
  [/^customlist_?/i, "customlist"],
  [/^customworkflow_?/i, "workflow"],
  [/^customsearch_?/i, "savedsearch"],
  [/^customrole_?/i, "role"],
];
export function lookupTable(id: string) {
  return LOOKUP_TABLES.find(([pattern]) => pattern.test(id))?.[1] ?? null;
}
/** Component IDs worth looking up (script IDs the compare knows how to find). */
export function lookupIds(components: BundleComponent[]) {
  return [...new Set(components.map((c) => c.id.trim()).filter((id) => /^[a-z0-9_]{1,100}$/i.test(id) && lookupTable(id)))];
}

/** The list as CSV, columns in the view's order. */
export function bundlesCsv(bundles: Bundle[]) {
  const columns: [string, keyof Bundle][] = [
    ["Name", "name"],
    ["Type", "type"],
    ["Bundle ID", "bundleId"],
    ["Version", "version"],
    ["App ID", "appId"],
    ["Abstract", "abstract"],
    ["Created By", "createdBy"],
    ["Created On", "createdOn"],
    ["Last Update", "lastUpdate"],
  ];
  const cell = (value: unknown) => {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [columns.map(([label]) => label), ...bundles.map((b) => columns.map(([, key]) => b[key]))]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}

/**
 * Whether a conversion run finished: the result file appeared, or its
 * lastModified moved past the snapshot taken before starting. Both values
 * come from NetSuite ("YYYY-MM-DD HH24:MI:SS" sorts as text), so the local
 * clock and time zone never matter.
 */
export function conversionFinished(before: SdfFileState, now: SdfFileState) {
  const created = !before.exists && now.exists;
  const updated =
    before.exists && now.exists && !!before.lastModified && !!now.lastModified && now.lastModified > before.lastModified;
  return { done: created || updated, created, updated };
}

export const SDF_POLL_MS = 5000;
export const SDF_WATCH_MS = 10 * 60 * 1000;

export function formatBytes(bytes: number | null | undefined) {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
export function formatDuration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
}
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type ConversionRecord = {
  at: number;
  outcome: "created" | "updated" | "timeout" | "stopped" | "failed";
  ms: number;
  message?: string;
};

/* ---------- Bundles view state ---------- */
export type ComponentsState = { loading: boolean; list?: BundleComponent[]; error?: string };
export type FileState = { loading: boolean; state?: SdfFileState; error?: string };
export type Phase = "idle" | "snapshot" | "starting" | "watching" | "done" | "timeout" | "stopped" | "failed";
export type Conversion = {
  status: SdfConversionStatus | null;
  checking: boolean;
  statusError: string;
  phase: Phase;
  startedAt: number;
  /** When each step finished: snapshot, started, ready. */
  doneAt: Partial<Record<"snapshot" | "started" | "ready", number>>;
  baseline: SdfFileState | null;
  error: string;
};
export type CompareState = { loading: boolean; error?: string; found?: Record<string, { table: string; id: unknown }>; unchecked?: string[] };
