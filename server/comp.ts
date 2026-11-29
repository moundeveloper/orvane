import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer, type Server } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// Comp: compositions built like an After Effects comp. Each comp is a folder
// <data>/comp/<id>/ with comp.json (the layer stack) and assets/ (plates,
// loops, sprites). Plates come from GLSL rendered offline in Chrome, from
// Blender run headless, or from generated images; ffmpeg encodes loops.

export const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PLAYER = fileURLToPath(new URL("./comp-player.js", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".webm": "video/webm", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".exr": "image/x-exr",
};
const BLENDS = ["normal", "screen", "multiply", "overlay", "soft-light", "lighten", "darken", "color-dodge", "plus-lighter", "difference", "luminosity"] as const;

export type Layer = {
  id: string; name?: string; kind: "image" | "video" | "text" | "canvas" | "color";
  src?: string; text?: string; code?: string; color?: string;
  x?: number; y?: number; w?: number; h?: number; opacity?: number; blend?: (typeof BLENDS)[number];
  depth?: number; visible?: boolean; filter?: string; mask?: string; style?: string;
  motion?: Record<string, Record<string, unknown>>;
};
export type Comp = {
  id: string; name: string; width: number; height: number; duration: number; background?: string;
  camera?: { scale: number; period: number; origin?: [number, number]; lift?: number };
  grain?: number; vignette?: number; layers: Layer[]; updatedAt?: number;
};

/** GLSL helpers every shader plate gets: hashing, value noise, periodic fbm, stars. */
export const GLSL_PRELUDE = `
uint hu(uvec2 v){v=v*1664525u+1013904223u;v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>16u;v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>16u;return v.x^v.y;}
float h2(ivec2 p){return float(hu(uvec2(p+ivec2(4096))))/4294967295.0;}
float h1(float x){return h2(ivec2(int(floor(x)),913));}
ivec2 wrapi(ivec2 i, ivec2 per){return ivec2(per.x>0?((i.x%per.x)+per.x)%per.x:i.x, per.y>0?((i.y%per.y)+per.y)%per.y:i.y);}
float vn(vec2 p, ivec2 per){ivec2 i=ivec2(floor(p));vec2 f=fract(p);vec2 u=f*f*f*(f*(f*6.-15.)+10.);
 float a=h2(wrapi(i,per)),b=h2(wrapi(i+ivec2(1,0),per)),c=h2(wrapi(i+ivec2(0,1),per)),d=h2(wrapi(i+ivec2(1,1),per));
 return mix(mix(a,b,u.x),mix(c,d,u.x),u.y);}
float vn(vec2 p){return vn(p,ivec2(0));}
float fbm(vec2 p, ivec2 per, int oct){float s=0.,a=.5,n=0.;for(int i=0;i<8;i++){if(i>=oct)break;s+=a*vn(p,per);n+=a;p=p*2.+vec2(17.3,9.1)*float(per.x==0&&per.y==0);per*=2;a*=.5;}return s/n;}
float fbm(vec2 p,int oct){return fbm(p,ivec2(0),oct);}
float stars(vec2 uv, float k, float prob, float px){vec2 p=uv*k;ivec2 i=ivec2(floor(p));float s=0.;
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ivec2 c=i+ivec2(x,y);float r=h2(c+ivec2(71,13));if(r>prob)continue;
  vec2 o=vec2(h2(c+ivec2(3,7)),h2(c+ivec2(11,5)));float b=pow(h2(c+ivec2(19,23)),3.);float d=length((p-vec2(c)-o)/k);
  float rad=max(px*0.55,0.0004+0.0009*b);s+=b*exp(-d*d/(rad*rad));}
 return s;}
`;

function findBrowser() {
  const candidates = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return process.env.ORVANE_COMP_BROWSER || process.env.ORVANE_UIMAKER_BROWSER || candidates.find((p) => fs.existsSync(p));
}
export function findBlender() {
  if (process.env.ORVANE_BLENDER) return process.env.ORVANE_BLENDER;
  for (const root of ["C:/Program Files/Blender Foundation", "/Applications/Blender.app/Contents/MacOS"]) {
    if (!fs.existsSync(root)) continue;
    if (root.endsWith("MacOS")) return path.join(root, "Blender");
    const versions = fs.readdirSync(root).filter((d) => /^Blender/.test(d)).sort().reverse();
    for (const v of versions) {
      const exe = path.join(root, v, "blender.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  return undefined;
}
const ffmpeg = () => process.env.ORVANE_FFMPEG || "ffmpeg";

function run(cmd: string, args: string[], { timeout = 600_000, cwd, env }: { timeout?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ code: number; out: string }>((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
    let out = "";
    const add = (d: Buffer) => { out = (out + d.toString()).slice(-20000); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => { child.kill(); reject(Error(`${path.basename(cmd)} timed out after ${Math.round(timeout / 1000)} s.`)); }, timeout);
    child.on("error", (e) => { clearTimeout(timer); reject(Error(`Could not start ${path.basename(cmd)}: ${e.message}`)); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out }); });
  });
}

type Browser = { newPage(o: object): Promise<Page>; close(): Promise<void>; on(e: "disconnected", fn: () => void): void };
type Page = {
  goto(url: string, o: object): Promise<unknown>;
  setContent(html: string, o?: object): Promise<void>;
  evaluate<T>(fn: string | ((arg: any) => T), arg?: unknown): Promise<T>;
  waitForFunction(fn: string, arg?: unknown, o?: object): Promise<unknown>;
  screenshot(o: object): Promise<Buffer>;
  on(e: "console", fn: (m: { text(): string; type(): string }) => void): void;
  close(): Promise<void>;
};

export class CompService {
  readonly root: string;
  private browsers = new Map<string, Promise<Browser>>();
  private serving?: Promise<{ server: Server; base: string }>;
  constructor(directory: string) {
    this.root = path.join(directory, "comp");
  }

  // ---------- storage ----------
  dir(id: string) {
    if (!ID.test(id)) throw Error("Comp IDs use lowercase letters, digits and dashes.");
    return path.join(this.root, id);
  }
  assets(id: string) { return path.join(this.dir(id), "assets"); }
  /** A path inside the comp's assets folder; refuses anything that escapes it. */
  asset(id: string, rel: string) {
    const base = this.assets(id), file = path.resolve(base, rel);
    if (file !== base && !file.startsWith(base + path.sep)) throw Error(`"${rel}" is outside the comp's assets folder.`);
    return file;
  }
  async list() {
    if (!fs.existsSync(this.root)) return [];
    const out = [];
    for (const id of await fsp.readdir(this.root)) {
      if (!ID.test(id)) continue;
      try {
        const c = await this.get(id);
        out.push({ id, name: c.name, layers: c.layers.length, width: c.width, height: c.height, updatedAt: c.updatedAt });
      } catch { /* not a comp */ }
    }
    return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }
  async get(id: string): Promise<Comp> {
    const file = path.join(this.dir(id), "comp.json");
    if (!fs.existsSync(file)) throw Error(`No comp "${id}". Create it with comp_write.`);
    return JSON.parse(await fsp.readFile(file, "utf8"));
  }
  async files(id: string) {
    const base = this.assets(id), out: { file: string; bytes: number }[] = [];
    const walk = async (d: string) => {
      for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else out.push({ file: path.relative(base, p).split(path.sep).join("/"), bytes: (await fsp.stat(p)).size });
      }
    };
    await walk(base);
    return out;
  }
  /** Creates or updates a comp. Whole layers list, or per-layer patches by id (null removes). */
  async write(id: string, input: Partial<Omit<Comp, "layers">> & { layers?: Layer[]; patch?: (Partial<Layer> & { id: string; remove?: boolean; before?: string })[] }) {
    const exists = fs.existsSync(path.join(this.dir(id), "comp.json"));
    const comp: Comp = exists ? await this.get(id) : { id, name: id, width: 1920, height: 1080, duration: 12, background: "#000", layers: [] };
    const { layers, patch, ...rest } = input;
    Object.assign(comp, rest, { id });
    if (layers) comp.layers = layers;
    for (const p of patch ?? []) {
      const i = comp.layers.findIndex((l) => l.id === p.id);
      if (p.remove) { if (i >= 0) comp.layers.splice(i, 1); continue; }
      const { before, remove: _r, ...fields } = p;
      let layer: Layer;
      if (i >= 0) layer = Object.assign(comp.layers[i]!, fields);
      else { if (!fields.kind) throw Error(`New layer "${p.id}" needs a kind.`); layer = fields as Layer; comp.layers.push(layer); }
      if (before !== undefined) {
        comp.layers.splice(comp.layers.indexOf(layer), 1);
        const j = comp.layers.findIndex((l) => l.id === before);
        comp.layers.splice(j < 0 ? comp.layers.length : j, 0, layer);
      }
    }
    const seen = new Set<string>();
    for (const l of comp.layers) {
      if (!l.id || seen.has(l.id)) throw Error(`Layer IDs must be unique and non-empty ("${l.id}").`);
      seen.add(l.id);
      if (!["image", "video", "text", "canvas", "color"].includes(l.kind)) throw Error(`Layer "${l.id}" has unknown kind "${l.kind}".`);
      if ((l.kind === "image" || l.kind === "video") && !l.src) throw Error(`Layer "${l.id}" needs src.`);
      if (l.src && !/^(data:|https?:)/.test(l.src)) this.asset(id, l.src);
      if (l.blend && !BLENDS.includes(l.blend)) throw Error(`Layer "${l.id}" blend must be one of ${BLENDS.join(", ")}.`);
    }
    comp.updatedAt = Date.now();
    await fsp.mkdir(this.assets(id), { recursive: true });
    await fsp.writeFile(path.join(this.dir(id), "comp.json"), JSON.stringify(comp, null, 2));
    const missing = comp.layers.filter((l) => l.src && !/^(data:|https?:)/.test(l.src) && !fs.existsSync(this.asset(id, l.src))).map((l) => `${l.id}: ${l.src}`);
    return { comp, assetsDir: this.assets(id), missing };
  }
  watch(listener: (id: string) => void) {
    fs.mkdirSync(this.root, { recursive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = fs.watch(this.root, { recursive: true }, (_e, file) => {
      if (!file) return;
      const id = String(file).split(/[\\/]/)[0]!;
      clearTimeout(timer);
      timer = setTimeout(() => listener(id), 300);
    });
    return () => { clearTimeout(timer); watcher.close(); };
  }

  // ---------- headless browser ----------
  private launch(angle = "d3d11") {
    let b = this.browsers.get(angle);
    if (!b) {
      const executablePath = findBrowser();
      if (!executablePath) throw Error("No Chrome or Edge installation was found for comp renders.");
      b = import("@playwright/test").then(({ chromium }) =>
        chromium.launch({ executablePath, headless: true, args: [`--use-angle=${angle}`, "--enable-gpu", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required", "--enable-unsafe-swiftshader"] }),
      ) as Promise<Browser>;
      this.browsers.set(angle, b);
      b.then((x) => x.on("disconnected", () => this.browsers.delete(angle)), () => this.browsers.delete(angle));
    }
    return b;
  }
  /** Serves comp folders and the player to the headless browser. */
  private server() {
    return (this.serving ??= new Promise((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          const url = new URL(req.url || "/", "http://x");
          const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
          let file: string | undefined;
          if (parts[0] === "favicon.ico") { res.writeHead(204); return res.end(); }
          if (parts[0] === "player.js") file = PLAYER;
          else if (parts[0] === "c" && parts[1] && parts[2] === "assets") file = this.asset(parts[1], parts.slice(3).join("/"));
          if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
          const stat = await fsp.stat(file), type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
          const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
          if (range) {
            const start = Number(range[1] || 0), end = range[2] ? Number(range[2]) : stat.size - 1;
            res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${stat.size}`, "accept-ranges": "bytes", "content-length": end - start + 1 });
            fs.createReadStream(file, { start, end }).pipe(res);
          } else {
            res.writeHead(200, { "content-type": type, "content-length": stat.size, "accept-ranges": "bytes", "cache-control": "no-store" });
            fs.createReadStream(file).pipe(res);
          }
        } catch { res.writeHead(404); res.end(); }
      });
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const a = server.address();
        if (!a || typeof a === "string") return reject(Error("No comp render port."));
        server.unref();
        resolve({ server, base: `http://127.0.0.1:${a.port}` });
      });
    }));
  }

  // ---------- shader plates ----------
  /**
   * Renders a GLSL plate. The shader defines `vec4 plate(vec2 uv, float t, float px)`:
   * uv is design space (height spans -0.5..0.5, y up), t runs 0..1 over the loop,
   * px is one pixel in uv units. Output: a still PNG (frames=1), or frames encoded
   * to a seamless WebM / PNG sequence.
   */
  async shader(id: string, o: { glsl: string; out: string; width: number; height: number; frames?: number; fps?: number; rect?: [number, number, number, number]; supersample?: number; crf?: number; alpha?: boolean; inputs?: Record<string, string> }) {
    const frames = Math.max(1, Math.min(1800, o.frames ?? 1)), ss = Math.max(1, Math.min(3, o.supersample ?? (frames > 1 ? 1.5 : 2)));
    const rw = Math.round(o.width * ss), rh = Math.round(o.height * ss);
    const aspect = o.width / o.height, rect = o.rect ?? [-aspect / 2, -0.5, aspect / 2, 0.5];
    // image inputs travel as data URLs so the about:blank render page can upload them
    const inputs: { name: string; url: string }[] = [];
    for (const [name, rel] of Object.entries(o.inputs ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,30}$/.test(name)) throw Error(`Input name "${name}" must be a GLSL identifier.`);
      const file = this.asset(id, rel);
      if (!fs.existsSync(file)) throw Error(`Input "${name}": ${rel} is not in the comp's assets.`);
      const type = MIME[path.extname(file).toLowerCase()];
      if (!type?.startsWith("image/") || type === "image/x-exr") throw Error(`Input "${name}": use a PNG, JPG or WebP image.`);
      inputs.push({ name, url: `data:${type};base64,${(await fsp.readFile(file)).toString("base64")}` });
    }
    const out = this.asset(id, o.out);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "orvane-comp-"));
    const log: string[] = [];
    try {
      let renderer = "";
      for (const angle of ["d3d11", "gl", "swiftshader"]) {
        const browser = await this.launch(angle);
        const page = await browser.newPage({ viewport: { width: 64, height: 64 } });
        page.on("console", (m) => { if (m.type() === "error" || /error/i.test(m.text())) log.push(m.text()); });
        try {
          await page.setContent("<canvas id=c></canvas>");
          renderer = await page.evaluate<string>(`(${SETUP})(${JSON.stringify({ w: rw, h: rh, src: GLSL_PRELUDE + "\n" + o.glsl, rect, inputs })})`);
          let failed = false;
          for (let i = 0; i < frames; i++) {
            const data = await page.evaluate<string | null>(`window.draw(${i / frames})`);
            if (!data) { failed = true; break; }
            await fsp.writeFile(path.join(tmp, `f${String(i).padStart(5, "0")}.png`), Buffer.from(data.split(",")[1]!, "base64"));
          }
          if (!failed) break;
          log.push(`Context lost on ${angle}; retrying with another backend.`);
          renderer = "";
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (/compile|link/i.test(msg) && !/context/i.test(msg)) throw Error(msg.replace(/^.*?Error: /, "Shader error: "));
          log.push(`${angle}: ${msg.slice(0, 300)}`);
          renderer = "";
        } finally {
          await page.close().catch(() => undefined);
        }
      }
      if (!renderer) throw Error("The shader could not render on any backend.\n" + log.join("\n"));
      const encoded = await this.encodeFrames(tmp, out, { fps: o.fps ?? 30, width: o.width, height: o.height, crf: o.crf, alpha: o.alpha, frames });
      return { file: path.relative(this.assets(id), out).split(path.sep).join("/"), renderer, frames, ...encoded, log: log.slice(-5) };
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  }

  private async encodeFrames(dir: string, out: string, o: { fps: number; width: number; height: number; crf?: number; alpha?: boolean; frames: number }) {
    const ext = path.extname(out).toLowerCase(), list = (await fsp.readdir(dir)).filter((f) => f.endsWith(".png")).sort();
    if (!list.length) throw Error("No frames to encode.");
    const pattern = path.join(dir, list[0]!.replace(/\d+(?=\.png$)/, (d) => `%0${d.length}d`));
    const scale = `scale=${o.width}:${o.height}:flags=lanczos`;
    let args: string[];
    if (list.length === 1 || [".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
      const first = path.join(dir, list[0]!);
      args = ["-v", "error", "-y", "-i", first, "-vf", ext === ".webp" && o.alpha !== false ? `${scale},format=yuva420p` : scale];
      if (ext === ".jpg" || ext === ".jpeg") args.push("-q:v", "2");
      if (ext === ".webp") args.push("-c:v", "libwebp", "-quality", "90");
      args.push("-frames:v", "1", out);
    } else if (ext === ".webm") {
      args = ["-v", "error", "-y", "-framerate", String(o.fps), "-i", pattern, "-vf", scale, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(o.crf ?? 34), "-row-mt", "1", "-pix_fmt", o.alpha ? "yuva420p" : "yuv420p", out];
    } else if (ext === ".mp4") {
      args = ["-v", "error", "-y", "-framerate", String(o.fps), "-i", pattern, "-vf", scale, "-c:v", "libx264", "-crf", String(o.crf ?? 20), "-pix_fmt", "yuv420p", "-movflags", "+faststart", out];
    } else throw Error("Output must end in .png, .jpg, .webp, .webm or .mp4.");
    const r = await run(ffmpeg(), args);
    if (r.code) throw Error("ffmpeg failed: " + r.out.trim().split("\n").slice(-3).join(" "));
    const bytes = (await fsp.stat(out)).size;
    const seam = list.length > 2 ? await this.seam(path.join(dir, list.at(-1)!), path.join(dir, list[0]!), path.join(dir, list[1]!)) : undefined;
    return { bytes, ...(seam ? { seam } : {}) };
  }
  /** Loop check: difference last→first compared with a normal frame step. */
  private async seam(last: string, first: string, second: string) {
    const diff = async (a: string, b: string) => {
      const r = await run(ffmpeg(), ["-v", "error", "-i", a, "-i", b, "-filter_complex", "[0][1]blend=all_mode=difference,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"]);
      return Number(/YAVG=([\d.]+)/.exec(r.out)?.[1] ?? NaN);
    };
    const [wrap, step] = await Promise.all([diff(last, first), diff(second, first)]);
    const ratio = step > 0 ? wrap / step : wrap > 0 ? Infinity : 1;
    return { wrapDiff: +wrap.toFixed(4), stepDiff: +step.toFixed(4), ratio: +ratio.toFixed(2), seamless: ratio < 1.6 };
  }

  /** Encodes a folder of PNG frames (absolute path, or relative to assets) into a loop. */
  async encode(id: string, o: { frames: string; out: string; fps?: number; width?: number; height?: number; crf?: number; alpha?: boolean }) {
    const dir = path.isAbsolute(o.frames) ? o.frames : this.asset(id, o.frames);
    const list = (await fsp.readdir(dir)).filter((f) => f.endsWith(".png")).sort();
    if (!list.length) throw Error(`No PNG frames in ${dir}.`);
    let { width, height } = o;
    if (!width || !height) {
      const r = await run(process.env.ORVANE_FFPROBE || "ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", path.join(dir, list[0]!)]);
      const [w, h] = r.out.trim().split(",").map(Number);
      width ||= w; height ||= h;
    }
    const out = this.asset(id, o.out);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    return { file: o.out, frames: list.length, ...(await this.encodeFrames(dir, out, { fps: o.fps ?? 30, width: width!, height: height!, crf: o.crf, alpha: o.alpha, frames: list.length })) };
  }

  // ---------- Blender ----------
  /**
   * Runs a Blender Python script headless. The script gets ASSETS (the comp's
   * assets folder) and OUT (a fresh frames folder inside it) as globals and env
   * vars ORVANE_COMP_ASSETS / ORVANE_COMP_OUT.
   */
  async blender(id: string, o: { script: string; blend?: string; timeoutSeconds?: number; name?: string }) {
    const exe = findBlender();
    if (!exe) throw Error("Blender was not found. Install it or set ORVANE_BLENDER to blender.exe.");
    const assets = this.assets(id);
    await fsp.mkdir(assets, { recursive: true });
    const outDir = this.asset(id, `blender/${o.name ?? "render"}`);
    await fsp.mkdir(outDir, { recursive: true });
    const before = new Map((await this.files(id)).map((f) => [f.file, f.bytes]));
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "orvane-blender-"));
    const script = path.join(tmp, "script.py");
    await fsp.writeFile(script, `import os\nASSETS = ${JSON.stringify(assets)}\nOUT = ${JSON.stringify(outDir)}\n` + o.script);
    const args = ["-b"];
    if (o.blend) args.push(this.asset(id, o.blend));
    args.push("--factory-startup", "--python-exit-code", "1", "--python", script);
    const started = Date.now();
    try {
      const r = await run(exe, args, { timeout: Math.min(3600, o.timeoutSeconds ?? 900) * 1000, cwd: assets, env: { ORVANE_COMP_ASSETS: assets, ORVANE_COMP_OUT: outDir } });
      const after = await this.files(id);
      const changed = after.filter((f) => before.get(f.file) !== f.bytes).map((f) => f.file);
      const tail = r.out.split("\n").filter((l) => l.trim() && !/^Fra:\d+ Mem:/.test(l)).slice(-25).join("\n");
      if (r.code) throw Error(`Blender exited with code ${r.code}.\n${tail}`);
      return { blender: exe, seconds: Math.round((Date.now() - started) / 1000), outDir: path.relative(assets, outDir).split(path.sep).join("/"), changed: changed.slice(0, 200), changedCount: changed.length, log: tail };
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  }

  // ---------- renders of the comp ----------
  /** PNG of the comp at time t, drawn by the same player the app and exports use. */
  async view(id: string, o: { t?: number; width?: number; height?: number } = {}) {
    const comp = await this.get(id);
    const [browser, { base }] = await Promise.all([this.launch(), this.server()]);
    const width = o.width ?? 1280, height = o.height ?? Math.round((width * comp.height) / comp.width);
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    try {
      await page.goto(`${base}/player.js`, { waitUntil: "load" });
      await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}#host{position:fixed;inset:0}</style></head><body><div id=host></div><script src="${base}/player.js"></script></body></html>`, { waitUntil: "load" });
      await page.evaluate(`(async()=>{window.ctl=mountComp(document.getElementById('host'),${JSON.stringify(comp)},${JSON.stringify(`${base}/c/${id}/assets/`)});await window.ctl.seek(${Number(o.t ?? 0)});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()`);
      return { png: await page.screenshot({ type: "png" }), errors };
    } finally {
      await page.close().catch(() => undefined);
    }
  }
  /** The comp at time t next to a reference image, with palette and finish statistics for both. */
  async compare(id: string, o: { reference: string; t?: number; height?: number }) {
    const comp = await this.get(id);
    const ref = this.asset(id, o.reference);
    if (!fs.existsSync(ref)) throw Error(`${o.reference} is not in the comp's assets.`);
    const height = o.height ?? 540;
    const frame = await this.view(id, { t: o.t, width: Math.round((height * comp.width) / comp.height), height });
    const [browser, { base }] = await Promise.all([this.launch(), this.server()]);
    const page = await browser.newPage({ viewport: { width: 64, height: 64 } });
    try {
      await page.goto(`${base}/player.js`, { waitUntil: "load" });
      const refUrl = `${base}/c/${id}/assets/${o.reference.split("/").map(encodeURIComponent).join("/")}`;
      const r = await page.evaluate<{ png: string; a: Stats; b: Stats }>(`(${COMPARE})(${JSON.stringify({ frame: "data:image/png;base64," + frame.png.toString("base64"), ref: refUrl, height })})`);
      const fmt = (s: Stats) => [
        `brightness ${s.brightness}  contrast ${s.contrast}  saturation ${s.saturation}`,
        `dark/mid/light ${s.dark}% / ${s.mid}% / ${s.light}%  hue ${s.hue === null ? "neutral" : s.hue + "°"}  edge density ${s.edges}`,
        `palette ${s.palette.join(" ")}`,
      ].join("\n  ");
      const d = (k: "brightness" | "contrast" | "saturation" | "edges") => { const v = +(r.b[k] - r.a[k]).toFixed(3); return `${k} ${v > 0 ? "+" : ""}${v}`; };
      const report = [
        `Left: reference ${o.reference}. Right: ${id} at t=${o.t ?? 0}s.`,
        `Reference:\n  ${fmt(r.a)}`,
        `Comp:\n  ${fmt(r.b)}`,
        `Comp minus reference: ${d("brightness")}, ${d("contrast")}, ${d("saturation")}, ${d("edges")}.`,
        "Brightness, contrast and saturation run 0-1. Edge density is the mean luminance gradient at a fixed 360 px height: higher means more fine texture and hard detail.",
        ...(frame.errors.length ? ["Page errors:", ...frame.errors.slice(0, 5)] : []),
      ].join("\n");
      return { png: Buffer.from(r.png.split(",")[1]!, "base64"), report };
    } finally {
      await page.close().catch(() => undefined);
    }
  }
  /** Measures playback in headless Chrome on this machine's GPU for a few seconds. */
  async perf(id: string, seconds = 4) {
    const comp = await this.get(id);
    const [browser, { base }] = await Promise.all([this.launch(), this.server()]);
    const page = await browser.newPage({ viewport: { width: comp.width, height: comp.height } });
    try {
      await page.setContent(`<!doctype html><html><body style="margin:0;background:#000"><div id=host style="position:fixed;inset:0"></div><script src="${base}/player.js"></script></body></html>`, { waitUntil: "load" });
      return await page.evaluate(`(async()=>{const c=mountComp(document.getElementById('host'),${JSON.stringify(comp)},${JSON.stringify(`${base}/c/${id}/assets/`)});c.play();await new Promise(r=>setTimeout(r,800));const ts=[];await new Promise(r=>{const f=t=>{ts.push(t);if(t-ts[0]<${seconds * 1000})requestAnimationFrame(f);else r()};requestAnimationFrame(f)});const d=ts.slice(1).map((x,i)=>x-ts[i]).sort((a,b)=>a-b);c.pause();return{fps:+(d.length/((ts.at(-1)-ts[0])/1000)).toFixed(1),p50:+d[d.length>>1].toFixed(1),p95:+d[Math.floor(d.length*.95)].toFixed(1),note:'Headless Chrome on this machine at the comp size; the Orvane window adds its own work.'}})()`);
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  /** Self-contained player page for the comp (assets referenced at assetBase). */
  async page(id: string, assetBase: string, chrome = "") {
    const comp = await this.get(id);
    const player = await fsp.readFile(PLAYER, "utf8");
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${comp.name.replace(/</g, "&lt;")}</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:${comp.background || "#000"}}#host{position:fixed;inset:0}</style></head>
<body><div id="host"></div>${chrome}
<script>${player}</script>
<script>
const comp = ${JSON.stringify(comp)};
const ctl = mountComp(document.getElementById("host"), comp, ${JSON.stringify(assetBase)});
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
addEventListener("resize", () => ctl.fit());
document.addEventListener("visibilitychange", () => (document.hidden ? ctl.pause() : !reduced && !window.__held && ctl.play()));
addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input,textarea")) return;
  if (e.key === " ") { e.preventDefault(); window.__held = ctl.playing; ctl.playing ? ctl.pause() : ctl.play(); }
});
if (reduced) ctl.seek(comp.duration / 3); else ctl.play();
window.__scene = { seek: (s) => ctl.seek(s), ctl };
</script></body></html>`;
  }
  /** Copies the comp into a UI Maker Lab round as a variant page plus its assets. */
  async exportLab(id: string, labDir: string, variant: string) {
    const comp = await this.get(id);
    const used = new Set(comp.layers.map((l) => l.src).filter((s): s is string => !!s && !/^(data:|https?:)/.test(s)));
    const target = path.join(labDir, "assets", `comp-${id}`);
    await fsp.mkdir(target, { recursive: true });
    let bytes = 0;
    for (const rel of used) {
      const from = this.asset(id, rel), to = path.join(target, rel);
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.copyFile(from, to);
      bytes += (await fsp.stat(to)).size;
    }
    const html = await this.page(id, `assets/comp-${id}/`);
    await fsp.writeFile(path.join(labDir, `${variant}.html`), html);
    return { html, files: used.size, bytes };
  }
  async close() {
    for (const b of this.browsers.values()) await b.then((x) => x.close()).catch(() => undefined);
    this.browsers.clear();
    if (this.serving) (await this.serving.catch(() => undefined))?.server.close();
  }
}

type Stats = { brightness: number; contrast: number; saturation: number; dark: number; mid: number; light: number; hue: number | null; edges: number; palette: string[] };
// Runs inside the headless page: puts reference and frame side by side and measures both.
const COMPARE = `async ({ frame, ref, height }) => {
  const load = async (src) => { const i = new Image(); i.src = src; await i.decode(); return i; };
  const [b, a] = await Promise.all([load(frame), load(ref)]);
  const wa = Math.round(a.naturalWidth * height / a.naturalHeight), wb = Math.round(b.naturalWidth * height / b.naturalHeight), gap = 8;
  const c = document.createElement("canvas"); c.width = wa + gap + wb; c.height = height;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(a, 0, 0, wa, height); x.drawImage(b, wa + gap, 0, wb, height);
  function stats(img) {
    const H = 360, W = Math.round(img.naturalWidth * H / img.naturalHeight);
    const k = document.createElement("canvas"); k.width = W; k.height = H;
    const g = k.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data, n = W * H, L = new Float32Array(n);
    let sl = 0, sl2 = 0, ss = 0, dark = 0, light = 0, hx = 0, hy = 0, hn = 0; const samples = [];
    for (let i = 0; i < n; i++) {
      const r = d[i * 4] / 255, gg = d[i * 4 + 1] / 255, bb = d[i * 4 + 2] / 255;
      const l = 0.2126 * r + 0.7152 * gg + 0.0722 * bb; L[i] = l; sl += l; sl2 += l * l;
      const mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb), s = mx ? (mx - mn) / mx : 0; ss += s;
      if (l < 0.25) dark++; else if (l > 0.75) light++;
      if (s > 0.15 && mx > 0.1) {
        let h = mx === mn ? 0 : mx === r ? ((gg - bb) / (mx - mn)) % 6 : mx === gg ? (bb - r) / (mx - mn) + 2 : (r - gg) / (mx - mn) + 4;
        h *= Math.PI / 3; hx += Math.cos(h) * s; hy += Math.sin(h) * s; hn++;
      }
      if (i % 97 === 0) samples.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    }
    let e = 0;
    for (let y = 1; y < H - 1; y++) for (let xx = 1; xx < W - 1; xx++) {
      const i = y * W + xx;
      const gx = L[i + 1 - W] + 2 * L[i + 1] + L[i + 1 + W] - L[i - 1 - W] - 2 * L[i - 1] - L[i - 1 + W];
      const gy = L[i - 1 + W] + 2 * L[i + W] + L[i + 1 + W] - L[i - 1 - W] - 2 * L[i - W] - L[i + 1 - W];
      e += Math.hypot(gx, gy);
    }
    // k-means, 6 colours, seeded across luminance
    samples.sort((p, q) => (p[0] + p[1] + p[2]) - (q[0] + q[1] + q[2]));
    let cs = [0, 1, 2, 3, 4, 5].map((j) => samples[Math.floor((j + 0.5) / 6 * samples.length)].slice());
    for (let it = 0; it < 12; it++) {
      const acc = cs.map(() => [0, 0, 0, 0]);
      for (const p of samples) { let bi = 0, bd = Infinity; cs.forEach((cc, j) => { const dd = (p[0] - cc[0]) ** 2 + (p[1] - cc[1]) ** 2 + (p[2] - cc[2]) ** 2; if (dd < bd) { bd = dd; bi = j; } }); const A = acc[bi]; A[0] += p[0]; A[1] += p[1]; A[2] += p[2]; A[3]++; }
      cs = cs.map((cc, j) => acc[j][3] ? acc[j].slice(0, 3).map((v) => v / acc[j][3]) : cc);
    }
    const hex = (cc) => "#" + cc.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
    const mean = sl / n, r3 = (v) => +v.toFixed(3);
    return { brightness: r3(mean), contrast: r3(Math.sqrt(Math.max(0, sl2 / n - mean * mean))), saturation: r3(ss / n),
      dark: Math.round(dark / n * 100), mid: Math.round((n - dark - light) / n * 100), light: Math.round(light / n * 100),
      hue: hn > n * 0.01 ? Math.round(((Math.atan2(hy, hx) * 180 / Math.PI) + 360) % 360) : null,
      edges: r3(e / ((W - 2) * (H - 2))), palette: cs.map(hex) };
  }
  return { png: c.toDataURL("image/png"), a: stats(a), b: stats(b) };
}`;
// Runs inside the headless page: compiles the plate shader and exposes draw(t).
const SETUP = `async ({ w, h, src, rect, inputs = [] }) => {
  const c = document.getElementById("c");
  c.width = w; c.height = h;
  const gl = c.getContext("webgl2", { preserveDrawingBuffer: true, premultipliedAlpha: false, alpha: true, antialias: false });
  if (!gl) throw Error("WebGL2 is not available.");
  const vs = "#version 300 es\\nin vec2 p;void main(){gl_Position=vec4(p,0,1);}";
  const decl = inputs.map((i) => "uniform sampler2D " + i.name + ";uniform vec2 " + i.name + "_size;").join("\\n");
  const fs = "#version 300 es\\nprecision highp float;precision highp int;\\nuniform vec2 u_res;uniform float u_t;uniform vec4 u_rect;out vec4 o;\\n" + decl +
    "\\nvec2 rectST(vec2 uv){return (uv-u_rect.xy)/(u_rect.zw-u_rect.xy);}\\n" + src +
    "\\nvoid main(){vec2 uv=mix(u_rect.xy,u_rect.zw,gl_FragCoord.xy/u_res);o=plate(uv,u_t,(u_rect.w-u_rect.y)/u_res.y);}";
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error("compile: " + gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw Error("link: " + gl.getProgramInfoLog(pr));
  gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const l = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
  gl.uniform2f(gl.getUniformLocation(pr, "u_res"), w, h); gl.uniform4f(gl.getUniformLocation(pr, "u_rect"), rect[0], rect[1], rect[2], rect[3]);
  const ut = gl.getUniformLocation(pr, "u_t");
  // Image inputs: straight alpha (no premultiply), y flipped so st has y up like uv, mipmapped for minification.
  for (let i = 0; i < inputs.length; i++) {
    const bmp = await createImageBitmap(await (await fetch(inputs[i].url)).blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: "flipY" });
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(pr, inputs[i].name), i);
    gl.uniform2f(gl.getUniformLocation(pr, inputs[i].name + "_size"), bmp.width, bmp.height);
  }
  // Draw in strips so one heavy frame never trips the GPU watchdog.
  window.draw = (t) => {
    gl.uniform1f(ut, t); gl.enable(gl.SCISSOR_TEST);
    for (let y = 0; y < h; y += 64) { gl.scissor(0, y, w, 64); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish(); }
    if (gl.isContextLost()) return null;
    return c.toDataURL("image/png");
  };
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}`;
