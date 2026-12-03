// Shared parts of the NetSuite Records and Custom records views (ports of
// Magic NetSuite's RecordsView, RecordDetailView and CustomRecordsView): the
// SuiteQL they run, how a row is labelled and the NetSuite page addresses.
import type { Row } from "./netsuiteScripts";

/** A SuiteQL string literal's content ('' for '). */
export const sqlText = (value: string) => value.replace(/'/g, "''");
export const isNumeric = (value: string) => /^\d+$/.test(value.trim());
/** Only letters, digits and _ reach SQL as a table name. */
export const tableName = (value: string) => value.replace(/[^a-z0-9_]/gi, "");

// Transaction record types and their transaction.type code (Magic's list, extended).
const TRANSACTION_TYPES: Record<string, string> = {
  salesorder: "SalesOrd",
  invoice: "CustInvc",
  purchaseorder: "PurchOrd",
  vendorbill: "VendBill",
  vendorcredit: "VendCred",
  vendorpayment: "VendPymt",
  estimate: "Estimate",
  creditmemo: "CustCred",
  customerpayment: "CustPymt",
  customerdeposit: "CustDep",
  customerrefund: "CustRfnd",
  journalentry: "Journal",
  itemfulfillment: "ItemShip",
  itemreceipt: "ItemRcpt",
  cashsale: "CashSale",
  cashrefund: "CashRfnd",
  returnauthorization: "RtnAuth",
  transferorder: "TrnfrOrd",
  inventoryadjustment: "InvAdjst",
  expensereport: "ExpRept",
  opportunity: "Opprtnty",
  check: "Check",
  deposit: "Deposit",
};
const ENTITY_TYPES = new Set(["customer", "contact", "vendor", "partner", "employee", "lead", "prospect"]);
export const isTransactionType = (type: string) => type in TRANSACTION_TYPES;

/**
 * The SuiteQL that lists records of one type, tried in order until one
 * runs (Magic's buildSearchQueries): transactions by number or name,
 * entities by ID or name, everything else by name, script ID or ID.
 */
export function searchQueries(recordType: string, text: string): string[] {
  const type = tableName(recordType).toLowerCase();
  const q = text.trim();
  const like = (column: string) => `LOWER(${column}) LIKE '%${sqlText(q.toLowerCase())}%'`;
  const id = isNumeric(q) ? [`id = ${Number(q)}`] : [];
  if (TRANSACTION_TYPES[type]) {
    const match = q ? ` AND (${[...id, like("tranid"), like("BUILTIN.DF(entity)")].join(" OR ")})` : "";
    // Also the memo and the reference number (a vendor bill's invoice number).
    const wide = q ? ` AND (${[...id, like("tranid"), like("BUILTIN.DF(entity)"), like("memo"), like("otherrefnum")].join(" OR ")})` : "";
    return [
      `SELECT id, tranid, BUILTIN.DF(entity) AS entity, trandate, BUILTIN.DF(status) AS status, foreigntotal AS amount, BUILTIN.DF(currency) AS currency, otherrefnum, memo FROM transaction WHERE type = '${TRANSACTION_TYPES[type]}'${wide} ORDER BY id DESC`,
      `SELECT id, tranid, BUILTIN.DF(entity) AS entity, trandate, BUILTIN.DF(status) AS status, foreigntotal AS amount, BUILTIN.DF(currency) AS currency FROM transaction WHERE type = '${TRANSACTION_TYPES[type]}'${match} ORDER BY id DESC`,
      `SELECT id, tranid, BUILTIN.DF(entity) AS entity, trandate FROM transaction WHERE type = '${TRANSACTION_TYPES[type]}'${match} ORDER BY id DESC`,
    ];
  }
  const where = (columns: string[]) => (q ? ` WHERE ${[...id, ...columns.map(like)].join(" OR ")}` : "");
  if (ENTITY_TYPES.has(type))
    return [
      `SELECT id, entityid, altname, email FROM ${type}${where(["entityid", "altname"])} ORDER BY id DESC`,
      `SELECT id, entityid FROM ${type}${where(["entityid"])} ORDER BY id DESC`,
    ];
  if (type === "script")
    return [`SELECT id, name, scriptid, scripttype FROM script${where(["name", "scriptid"])} ORDER BY id DESC`];
  return [
    `SELECT id, name, lastmodified FROM ${type}${where(["name"])} ORDER BY id DESC`,
    `SELECT id, name FROM ${type}${where(["name"])} ORDER BY id DESC`,
    `SELECT id, itemid, displayname FROM ${type}${where(["itemid", "displayname"])} ORDER BY id DESC`,
    `SELECT id, entityid, altname FROM ${type}${where(["entityid", "altname"])} ORDER BY id DESC`,
    `SELECT id, scriptid, name FROM ${type}${where(["scriptid", "name"])} ORDER BY id DESC`,
    ...(q ? (isNumeric(q) ? [`SELECT id FROM ${type} WHERE id = ${Number(q)}`] : []) : [`SELECT id FROM ${type} ORDER BY id DESC`]),
  ];
}

const text = (value: unknown) => String(value ?? "").trim();
/** A record row's name (Magic's rowLabel). */
export const rowLabel = (row: Row) =>
  [row.tranid, row.name, row.companyname, row.entityid, row.altname, row.itemid, row.displayname, row.scriptid]
    .map(text)
    .find(Boolean) || `#${row.id ?? ""}`;
/** The muted line under a record's name. */
export const rowMeta = (row: Row) =>
  [row.tranid ? row.entity : "", row.otherrefnum ? `Ref ${text(row.otherrefnum)}` : "", text(row.memo).slice(0, 60), row.entityid && row.altname !== row.entityid ? row.altname : "", row.displayname !== row.itemid ? row.displayname : "", row.email, row.scripttype, `#${row.id}`]
    .map(text)
    .filter(Boolean)
    .join(" · ");
export function formatAmount(row: Row) {
  if (row.amount === null || row.amount === undefined || row.amount === "") return "";
  const n = Number(row.amount);
  const value = Number.isFinite(n) ? n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(row.amount);
  return row.currency ? `${row.currency} ${value}` : value;
}
/** NetSuite dates come as "17 July, 2026" or "2026-07-17"; show "17 Jul 2026". */
export function shortDate(value: unknown) {
  const raw = text(value);
  if (!raw) return "";
  const time = Date.parse(raw.replace(",", ""));
  if (!Number.isFinite(time)) return raw;
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

// ---- Custom records ----
export type CustomRecordType = {
  id: number;
  name: string;
  scriptid: string;
  description: string;
  owner: string;
  ownerId: number | null;
  bundles: string[];
  modified: string;
};
export const CUSTOM_RECORD_TYPES_SQL =
  "SELECT internalid, name, scriptid, description, owner AS ownerid, BUILTIN.DF(owner) AS owner, frombundle, lastmodifieddate FROM customrecordtype WHERE isinactive = 'F' ORDER BY name";
export function parseCustomRecordType(row: Row): CustomRecordType {
  return {
    id: Number(row.internalid),
    name: text(row.name) || text(row.scriptid),
    scriptid: text(row.scriptid).toLowerCase(),
    description: text(row.description),
    owner: text(row.owner),
    ownerId: row.ownerid === null || row.ownerid === undefined ? null : Number(row.ownerid),
    bundles: text(row.frombundle).split(",").map((b) => b.trim()).filter(Boolean),
    modified: text(row.lastmodifieddate),
  };
}
/** One query that counts the records of several custom record types. */
export const countsSql = (scriptids: string[]) =>
  scriptids.map((id) => `SELECT '${sqlText(id)}' AS t, COUNT(*) AS c FROM ${tableName(id)}`).join(" UNION ALL ");
export const fieldsSql = (typeId: number) =>
  `SELECT scriptid, name, fieldvaluetype, BUILTIN.DF(fieldvaluetyperecord) AS source, ismandatory, description FROM customfield WHERE fieldtype = 'RECORD' AND recordtype = ${Math.trunc(typeId)} ORDER BY name`;
export const fieldCountsSql =
  "SELECT recordtype, COUNT(*) AS c FROM customfield WHERE fieldtype = 'RECORD' GROUP BY recordtype";
export const newestSql = (scriptid: string) => [
  `SELECT id, name, lastmodified FROM ${tableName(scriptid)} ORDER BY id DESC`,
  `SELECT id, lastmodified FROM ${tableName(scriptid)} ORDER BY id DESC`,
];
export const customRecordPages = (origin: string, typeId: number) => ({
  list: `${origin}/app/common/custom/custrecordentrylist.nl?rectype=${typeId}`,
  create: `${origin}/app/common/custom/custrecordentry.nl?rectype=${typeId}`,
  edit: `${origin}/app/common/custom/custrecord.nl?id=${typeId}`,
});

// ---- Record detail ----
export type RecordField = { id: string; label: string; type: string | null; value: unknown; text: string | null };
export type RecordSublist = { id: string; lines: number; columns: { id: string; label: string }[]; rows: Record<string, [unknown, string | null]>[] };
export type SystemNote = { at: string; who: string; field: string; oldvalue: string | null; newvalue: string | null; context: string | null; type: number | null };
export type RecordDetail = {
  kind: string;
  id: number;
  url: string | null;
  fields: RecordField[];
  sublists: RecordSublist[];
  notes: SystemNote[] | null;
  scripts: Row[];
};
export const emptyValue = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);
export function valueText(value: unknown): string {
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  if (value === true) return "Yes";
  if (value === false) return "No";
  return value === null || value === undefined ? "" : String(value);
}
/** Body fields grouped like the mock: standard first, then custom. */
export function groupFields(fields: RecordField[]) {
  const custom = (id: string) => /^cust(body|entity|item|record|event|col)/i.test(id);
  return [
    { label: "Main", fields: fields.filter((f) => !custom(f.id)) },
    { label: "Custom", fields: fields.filter((f) => custom(f.id)) },
  ].filter((g) => g.fields.length);
}

// ---- Shared, cached reads ----
type Request = (op: string, args?: Record<string, unknown>) => Promise<Row>;
const TEN_MINUTES = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();
/** One read per environment and key for ten minutes; a failure is not kept. */
export function cached<T>(environment: string, key: string, read: () => Promise<T>): Promise<T> {
  const id = `${environment}|${key}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TEN_MINUTES) return hit.value as Promise<T>;
  const value = read();
  cache.set(id, { at: Date.now(), value });
  value.catch(() => cache.get(id)?.value === value && cache.delete(id));
  return value;
}
export const forgetCached = (environment: string, key: string) => cache.delete(`${environment}|${key}`);
export type RecordType = { id: string; name: string; custom: boolean; typeId?: number };
export const loadRecordTypes = (environment: string, request: Request) =>
  cached(environment, "record-types", async () =>
    ((await request("record-types")).types as RecordType[]).sort((a, b) => a.name.localeCompare(b.name)),
  );
/** Installed and created bundles (Setup > Bundles CSV exports), for names. */
export const loadBundles = (environment: string, request: Request) =>
  cached(environment, "bundles", async () => {
    const { parseBundleList } = await import("./netsuiteBundles");
    const results = await Promise.allSettled((["I", "S"] as const).map((bundleType) => request("bundles", { bundleType })));
    return results.flatMap((result, index) =>
      result.status === "fulfilled" ? parseBundleList(String(result.value?.csv ?? ""), index === 0 ? "installed" : "created") : [],
    );
  });
/** Every page of a SELECT through the "query" read (100 rows a page). */
export async function queryAll(request: Request, sql: string, limit = 5000): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; offset < limit; offset += 100) {
    const page = await request("query", { sql, offset });
    const list = (page.rows ?? []) as Row[];
    rows.push(...list);
    const total = Number(page.totalCount ?? 0);
    if (list.length < 100 || rows.length >= total) break;
  }
  return rows;
}
/** The first query of a list that NetSuite accepts. */
export async function firstWorking(request: Request, queries: string[], offset = 0) {
  let last: unknown;
  for (const sql of queries) {
    try {
      return { sql, page: await request("query", { sql, offset }) };
    } catch (error) {
      last = error;
    }
  }
  throw last ?? Error("No query to run.");
}
