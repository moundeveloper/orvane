// The bundle's SDF project: NetSuite's sdf_conversion_<id>.zip unpacked in
// the renderer (stored and deflated entries, via DecompressionStream), the
// project tree for the explorer, and a ZIP writer for "Download SDF" that
// includes the generated manifest.xml (port of Magic's BundleSdfProjectView,
// which used fflate).

export type ZipEntry = { path: string; directory: boolean; bytes: Uint8Array };

async function inflateRaw(data: Uint8Array) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function deflateRaw(data: Uint8Array) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZip(bytes: Uint8Array): Promise<ZipEntry[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw Error("The SDF archive is not a readable ZIP file.");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count === 0xffff || offset === 0xffffffff) throw Error("ZIP64 archives are not supported.");
  const utf8 = new TextDecoder("utf-8"),
    latin1 = new TextDecoder("latin1");
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count && offset + 46 <= bytes.length; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const flags = view.getUint16(offset + 8, true),
      method = view.getUint16(offset + 10, true),
      size = view.getUint32(offset + 20, true),
      nameLength = view.getUint16(offset + 28, true),
      extra = view.getUint16(offset + 30, true),
      comment = view.getUint16(offset + 32, true),
      local = view.getUint32(offset + 42, true);
    const raw = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = (flags & 0x0800 ? utf8 : latin1).decode(raw).replace(/\\/g, "/");
    if (flags & 1) throw Error("Encrypted ZIP archives are not supported.");
    offset += 46 + nameLength + extra + comment;
    const path = name.replace(/^\/+|\/+$/g, "");
    if (!path || path.split("/").includes("..")) continue;
    if (name.endsWith("/")) {
      entries.push({ path, directory: true, bytes: new Uint8Array() });
      continue;
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) entries.push({ path, directory: false, bytes: data.slice() });
    else if (method === 8) entries.push({ path, directory: false, bytes: await inflateRaw(data) });
    else throw Error(`“${name}” uses an unsupported compression.`);
  }
  return entries;
}

let crcTable: Uint32Array | undefined;
export function crc32(data: Uint8Array) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A standard ZIP (deflate, UTF-8 names) of the project, folders included. */
export async function writeZip(entries: ZipEntry[], date = new Date()) {
  const encoder = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const locals: Uint8Array[] = [],
    centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.directory ? `${entry.path}/` : entry.path);
    const raw = entry.directory ? new Uint8Array() : entry.bytes;
    const deflated = raw.length ? await deflateRaw(raw) : raw;
    const stored = deflated.length >= raw.length;
    const data = stored ? raw : deflated;
    const crc = crc32(raw);
    const header = new Uint8Array(30 + name.length);
    const h = new DataView(header.buffer);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, stored ? 0 : 8, true);
    h.setUint16(10, time, true);
    h.setUint16(12, day, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, raw.length, true);
    h.setUint16(26, name.length, true);
    header.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, stored ? 0 : 8, true);
    c.setUint16(12, time, true);
    c.setUint16(14, day, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(38, entry.directory ? 0x10 : 0, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(header, data);
    centrals.push(central);
    offset += header.length + data.length;
  }
  const centralSize = centrals.reduce((n, part) => n + part.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  return new Blob([...locals, ...centrals, end].map((part) => part as BlobPart), { type: "application/zip" });
}

export type ProjectEntry = {
  path: string;
  name: string;
  directory: boolean;
  /** Not in the archive: made by Orvane (manifest.xml). */
  generated: boolean;
  bytes: Uint8Array | null;
  children: ProjectEntry[];
};

const baseName = (path: string) => path.split("/").pop() || path;
const parentPath = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** Folders first, then natural name order, at every level. */
export function buildTree(entries: ZipEntry[], generated = new Set<string>()) {
  const byPath = new Map<string, ProjectEntry>();
  const folder = (path: string): void => {
    if (!path || byPath.has(path)) return;
    folder(parentPath(path));
    byPath.set(path, { path, name: baseName(path), directory: true, generated: false, bytes: null, children: [] });
  };
  for (const entry of entries) {
    if (entry.directory) {
      folder(entry.path);
      continue;
    }
    folder(parentPath(entry.path));
    byPath.set(entry.path, {
      path: entry.path,
      name: baseName(entry.path),
      directory: false,
      generated: generated.has(entry.path),
      bytes: entry.bytes,
      children: [],
    });
  }
  const roots: ProjectEntry[] = [];
  for (const entry of byPath.values()) (byPath.get(parentPath(entry.path))?.children ?? roots).push(entry);
  const sort = (list: ProjectEntry[]) => {
    list.sort((a, b) =>
      a.directory === b.directory ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.directory ? -1 : 1,
    );
    list.forEach((entry) => sort(entry.children));
  };
  sort(roots);
  return roots;
}

export function walk(entries: ProjectEntry[], out: ProjectEntry[] = []) {
  for (const entry of entries) {
    out.push(entry);
    walk(entry.children, out);
  }
  return out;
}

const TEXT = new Set([
  "xml", "js", "cjs", "mjs", "ts", "json", "html", "htm", "css", "scss", "txt", "md", "csv", "ftl",
  "properties", "yml", "yaml", "sql", "sh", "bat", "ps1", "project", "manifest", "lock", "gitignore",
]);
export function extension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : name.toLowerCase();
}
export function isText(entry: ProjectEntry) {
  if (!entry.bytes || entry.directory) return false;
  return TEXT.has(extension(entry.name)) || !entry.bytes.subarray(0, 4096).includes(0);
}
export function textOf(entry: ProjectEntry) {
  return entry.bytes ? new TextDecoder().decode(entry.bytes) : "";
}
export type PreviewKind = "text" | "image" | "pdf" | "binary";
export function previewKind(entry: ProjectEntry): PreviewKind {
  const ext = extension(entry.name);
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  return isText(entry) ? "text" : "binary";
}
export function mimeOf(name: string) {
  return (
    ({
      png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
      svg: "image/svg+xml", pdf: "application/pdf", xml: "application/xml", js: "text/javascript",
      json: "application/json", html: "text/html", css: "text/css", txt: "text/plain",
    } as Record<string, string>)[extension(name)] || "application/octet-stream"
  );
}

/** SDF object types in Objects/, by XML root element. */
export function objectCounts(entries: ProjectEntry[]) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.directory || !/^objects\//i.test(entry.path) || extension(entry.name) !== "xml" || !entry.bytes) continue;
    const root = new TextDecoder().decode(entry.bytes.subarray(0, 600)).match(/<([a-z][a-z0-9]*)[\s>]/i)?.[1]?.toLowerCase();
    if (root && root !== "xml") counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Uint8Array → base64 without blowing the call stack on large files. */
export function toBase64(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}
export function fromBase64(text: string) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
