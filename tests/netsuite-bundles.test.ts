// NetSuite Bundles view helpers: list filter/sort, component groups, the
// compare's lookup IDs, conversion completion and the SDF ZIP round trip.
//   node --import tsx --test tests/netsuite-bundles.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  bundlesCsv,
  conversionFinished,
  filterBundles,
  groupComponents,
  lookupIds,
  lookupTable,
  sortBundles,
  type Bundle,
  type BundleComponent,
} from "../src/netsuiteBundles.ts";
import { buildTree, crc32, objectCounts, readZip, walk, writeZip } from "../src/netsuiteSdf.ts";

const bundle = (over: Partial<Bundle>): Bundle => ({
  name: "",
  bundleId: "1",
  version: "1.0",
  appId: "",
  abstract: "",
  createdBy: "",
  createdOn: "",
  lastUpdate: "",
  type: "created",
  ...over,
});
const component = (over: Partial<BundleComponent>): BundleComponent => ({
  name: "",
  id: "",
  referencedBy: "",
  isLocked: false,
  category: "",
  subCategory: "",
  ...over,
});

test("bundle search covers name, ID, abstract, app ID and creator; no type pressed means both", () => {
  const list = [
    bundle({ name: "CTK Ritenuta", bundleId: "412345", type: "created", createdBy: "A. Sabri" }),
    bundle({ name: "Italy Localization", bundleId: "303904", type: "installed", appId: "com.netsuite.italy", abstract: "Statutory reports" }),
  ];
  assert.equal(filterBundles(list, "", []).length, 2);
  assert.deepEqual(filterBundles(list, "", ["installed"]).map((b) => b.bundleId), ["303904"]);
  assert.deepEqual(filterBundles(list, "", ["installed", "created"]).length, 2);
  for (const query of ["ritenuta", "412345", "sabri"]) assert.deepEqual(filterBundles(list, query, []).map((b) => b.bundleId), ["412345"]);
  for (const query of ["statutory", "com.netsuite"]) assert.deepEqual(filterBundles(list, query, []).map((b) => b.bundleId), ["303904"]);
  assert.equal(filterBundles(list, "ritenuta", ["installed"]).length, 0);
});

test("sorting compares bundle IDs as numbers and dates by their value, not their text", () => {
  const list = [
    bundle({ bundleId: "99", lastUpdate: "3/11/2026" }),
    bundle({ bundleId: "1000", lastUpdate: "28/11/2026" }),
    bundle({ bundleId: "250", lastUpdate: "12/2/2024" }),
  ];
  assert.deepEqual(sortBundles(list, "bundleId", false).map((b) => b.bundleId), ["99", "250", "1000"]);
  assert.deepEqual(sortBundles(list, "lastUpdate", true).map((b) => b.bundleId), ["1000", "99", "250"]);
});

test("components group by category then subcategory in export order", () => {
  const groups = groupComponents([
    component({ name: "MR", category: "Scripts", subCategory: "Map/Reduce Script" }),
    component({ name: "Code", category: "Custom Fields", subCategory: "Transaction Body Field" }),
    component({ name: "UE", category: "Scripts", subCategory: "User Event Script" }),
    component({ name: "UE2", category: "Scripts", subCategory: "User Event Script" }),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.category, g.total, g.subGroups.map((s) => [s.subCategory, s.components.length])]),
    [
      ["Scripts", 3, [["Map/Reduce Script", 1], ["User Event Script", 2]]],
      ["Custom Fields", 1, [["Transaction Body Field", 1]]],
    ],
  );
});

test("the compare looks up only IDs it knows a table for", () => {
  assert.equal(lookupTable("customscript_ctk_mr"), "script");
  assert.equal(lookupTable("custbody_ctk_rit_code"), "customfield");
  assert.equal(lookupTable("custrecord_ctk_x"), "customrecordcustomfield");
  assert.equal(lookupTable("customrecord_ctk_rit_code"), "customrecordtype");
  assert.equal(lookupTable("SuiteScripts/ctk.js"), null);
  assert.deepEqual(
    lookupIds([
      component({ id: "customscript_a" }),
      component({ id: "customscript_a" }),
      component({ id: "" }),
      component({ id: "ctk_lib.js" }),
      component({ id: "custentity_b" }),
      component({ id: "customscript_x'; DROP" }),
    ]),
    ["customscript_a", "custentity_b"],
  );
});

test("a conversion is done when the archive appears or its lastModified moves past the snapshot", () => {
  const none = { exists: false, fileId: null, fileName: "sdf_conversion_1.zip", fileSize: null, lastModified: null };
  const old = { ...none, exists: true, fileId: 5, fileSize: 10, lastModified: "2026-11-28 14:02:37" };
  assert.deepEqual(conversionFinished(none, none), { done: false, created: false, updated: false });
  assert.deepEqual(conversionFinished(none, old), { done: true, created: true, updated: false });
  assert.deepEqual(conversionFinished(old, old), { done: false, created: false, updated: false });
  assert.deepEqual(conversionFinished(old, { ...old, lastModified: "2026-12-01 09:41:07" }), { done: true, created: false, updated: true });
});

test("the list exports as CSV with quoted cells", () => {
  const csv = bundlesCsv([bundle({ name: 'CTK "Ritenuta", d\'Acconto', bundleId: "412345" })]);
  assert.equal(csv.split("\r\n")[0], "Name,Type,Bundle ID,Version,App ID,Abstract,Created By,Created On,Last Update");
  assert.equal(csv.split("\r\n")[1], '"CTK ""Ritenuta"", d\'Acconto",created,412345,1.0,,,,,');
});

test("SDF archives round-trip through the ZIP writer and reader", async () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const text = (value: string) => new TextEncoder().encode(value);
  const blob = await writeZip([
    { path: "Objects", directory: true, bytes: new Uint8Array() },
    { path: "Objects/customscript_ctk_mr.xml", directory: false, bytes: text('<mapreducescript scriptid="customscript_ctk_mr"/>') },
    { path: "FileCabinet/SuiteScripts/ctk.js", directory: false, bytes: text("define([], () => ({}));\n".repeat(50)) },
    { path: "manifest.xml", directory: false, bytes: text("<manifest/>") },
  ]);
  const entries = await readZip(new Uint8Array(await blob.arrayBuffer()));
  assert.deepEqual(
    entries.map((e) => [e.path, e.directory, new TextDecoder().decode(e.bytes).length]),
    [
      ["Objects", true, 0],
      ["Objects/customscript_ctk_mr.xml", false, 49],
      ["FileCabinet/SuiteScripts/ctk.js", false, 1200],
      ["manifest.xml", false, 11],
    ],
  );
  const tree = buildTree(entries, new Set(["manifest.xml"]));
  assert.deepEqual(tree.map((e) => e.name), ["FileCabinet", "Objects", "manifest.xml"]);
  assert.equal(tree[2]!.generated, true);
  assert.deepEqual(walk(tree).map((e) => e.path), [
    "FileCabinet",
    "FileCabinet/SuiteScripts",
    "FileCabinet/SuiteScripts/ctk.js",
    "Objects",
    "Objects/customscript_ctk_mr.xml",
    "manifest.xml",
  ]);
  assert.deepEqual(objectCounts(walk(tree)), [["mapreducescript", 1]]);
});

test("the reader takes NetSuite's deflated entries and skips paths that climb out", async () => {
  // A hand-built archive: one deflated entry and one "../" entry.
  const entry = (name: string, data: Buffer, method: number, raw: Buffer, offset: number) => {
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    return { local: Buffer.concat([local, n, data]), central: Buffer.concat([central, n]) };
  };
  const raw = Buffer.from("<suitelet/>".repeat(20));
  const a = entry("Objects/customscript_sl.xml", deflateRawSync(raw), 8, raw, 0);
  const b = entry("../evil.txt", raw, 0, raw, a.local.length);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(a.central.length + b.central.length, 12);
  end.writeUInt32LE(a.local.length + b.local.length, 16);
  const zip = Buffer.concat([a.local, b.local, a.central, b.central, end]);
  const entries = await readZip(new Uint8Array(zip));
  assert.deepEqual(entries.map((e) => e.path), ["Objects/customscript_sl.xml"]);
  assert.equal(new TextDecoder().decode(entries[0]!.bytes), raw.toString());
});
