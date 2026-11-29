import { test, expect } from "@playwright/test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CompService, findBlender } from "../server/comp";

test.describe.configure({ mode: "serial" });

test("comp_write builds and patches a layer stack and refuses bad layers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-"));
  const comps = new CompService(dir);
  try {
    const first = await comps.write("plate", {
      name: "Plate",
      layers: [
        { id: "sky", kind: "image", src: "sky.jpg" },
        { id: "glow", kind: "image", src: "glow.png", blend: "screen" },
      ],
    });
    expect(first.missing).toEqual(["sky: sky.jpg", "glow: glow.png"]);
    // Patch: change one field, insert a layer before another, remove one.
    await comps.write("plate", { patch: [{ id: "glow", opacity: 0.5 }, { id: "fog", kind: "image", src: "fog.png", before: "glow" }, { id: "sky", remove: true }] });
    const comp = await comps.get("plate");
    expect(comp.layers.map((l) => l.id)).toEqual(["fog", "glow"]);
    expect(comp.layers[1]!.opacity).toBe(0.5);
    await expect(comps.write("plate", { patch: [{ id: "new" }] })).rejects.toThrow("needs a kind");
    await expect(comps.write("plate", { patch: [{ id: "x", kind: "image", src: "../../escape.png" }] })).rejects.toThrow("outside the comp's assets folder");
    await expect(comps.write("Bad ID", {})).rejects.toThrow("lowercase");
    expect((await comps.list()).map((c) => c.id)).toEqual(["plate"]);
  } finally {
    await comps.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("comp_shader renders a still and a seamless loop, comp_view draws the stack at a time", async () => {
  test.setTimeout(180_000);
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-"));
  const comps = new CompService(dir);
  try {
    const still = await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(vec3(fbm(uv*4.,5)),1.);}", out: "bg.jpg", width: 320, height: 180 });
    expect(still.bytes).toBeGreaterThan(1000);
    // Noise translated by whole periods over t loops without a seam …
    const loop = await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(vec3(fbm(vec2(uv.x*4.-t*4.,uv.y*4.),ivec2(4,0),4)),1.);}", out: "flow.webm", width: 160, height: 160, frames: 30, rect: [-0.5, -0.5, 0.5, 0.5] });
    expect(loop.seam?.seamless).toBe(true);
    // … and by a fraction of a period it jumps, which the seam check reports.
    const jump = await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(vec3(fbm(vec2(uv.x*4.-t*2.5,uv.y*4.),4)),1.);}", out: "jump.webm", width: 160, height: 160, frames: 30, rect: [-0.5, -0.5, 0.5, 0.5] });
    expect(jump.seam?.seamless).toBe(false);
    // A GLSL error comes back as a shader error, not a silent blank plate.
    await expect(comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return nope;}", out: "bad.png", width: 64, height: 64 })).rejects.toThrow(/Shader error|compile/);

    await comps.write("plate", {
      layers: [
        { id: "bg", kind: "image", src: "bg.jpg" },
        { id: "flow", kind: "video", src: "flow.webm", x: 860, y: 440, w: 200, h: 200, blend: "screen" },
        { id: "dot", kind: "canvas", code: "x.fillStyle='#f00';x.fillRect(t*100,0,50,50);" },
      ],
    });
    const view = await comps.view("plate", { t: 2, width: 640 });
    expect(view.errors).toEqual([]);
    expect(view.png.subarray(1, 4).toString()).toBe("PNG");
  } finally {
    await comps.close();
    await rm(dir, { recursive: true, force: true });
  }
});

/** RGB bytes of an image scaled to w×h (optionally cropped first), read through ffmpeg. */
function pixels(file: string, w: number, h: number, crop?: string) {
  const vf = (crop ? `crop=${crop},` : "") + `scale=${w}:${h}:flags=area`;
  return execFileSync(process.env.ORVANE_FFMPEG || "ffmpeg", ["-v", "error", "-i", file, "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
}
const meanDiff = (a: Buffer, b: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

test("comp_shader samples comp images as inputs, with y up like uv", async () => {
  test.setTimeout(180_000);
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-"));
  const comps = new CompService(dir);
  try {
    // top half red, bottom half blue
    await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return uv.y>0.?vec4(1,0,0,1):vec4(0,0,1,1);}", out: "src.png", width: 64, height: 32 });
    // copy it, and a mirrored copy (st.y flipped)
    await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return texture(src,rectST(uv));}", out: "same.png", width: 64, height: 32, inputs: { src: "src.png" } });
    await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){vec2 s=rectST(uv);return src_size.x==64.?texture(src,vec2(s.x,1.-s.y)):vec4(0,1,0,1);}", out: "flip.png", width: 64, height: 32, inputs: { src: "src.png" } });
    const top = (f: string) => [...pixels(comps.asset("plate", f), 1, 1, "64:12:0:0")];
    expect(top("same.png")[0]).toBeGreaterThan(200); // red on top
    expect(top("same.png")[2]).toBeLessThan(50);
    expect(top("flip.png")[2]).toBeGreaterThan(200); // blue on top, and src_size was right
    expect(top("flip.png")[1]).toBeLessThan(50);
    await expect(comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(1);}", out: "x.png", width: 16, height: 16, inputs: { src: "missing.png" } })).rejects.toThrow("not in the comp's assets");
  } finally {
    await comps.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("warp motion bends an image layer on the GPU, keeps the pinned edge, and comp_compare measures it", async () => {
  test.setTimeout(180_000);
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-"));
  const comps = new CompService(dir);
  try {
    await comps.shader("plate", { glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(vec3(step(.5,fract(uv.x*12.))),1.);}", out: "stripes.png", width: 640, height: 360 });
    const frame = async (warp?: Record<string, unknown>) => {
      await comps.write("plate", { width: 640, height: 360, duration: 8, background: "#808080", layers: [{ id: "s", kind: "image", src: "stripes.png", x: 0, y: 0, w: 640, h: 360, ...(warp ? { motion: { warp } } : {}) }] });
      const v = await comps.view("plate", { t: 1, width: 640 });
      expect(v.errors).toEqual([]);
      const file = join(dir, `f${Math.random().toString(36).slice(2)}.png`);
      await writeFile(file, v.png);
      return { top: pixels(file, 64, 6, "640:60:0:0"), bottom: pixels(file, 64, 6, "640:60:0:300") };
    };
    const plain = await frame();
    const still = await frame({ amp: 0, period: 4 });
    const moving = await frame({ amp: 40, period: 4, waves: 1, angle: 0, pin: "top", shade: 0 });
    // amp 0 draws the image unchanged; amp 40 pinned at the top bends the bottom, not the top
    expect(meanDiff(plain.top, still.top)).toBeLessThan(6);
    expect(meanDiff(plain.bottom, still.bottom)).toBeLessThan(6);
    expect(meanDiff(plain.top, moving.top)).toBeLessThan(25);
    expect(meanDiff(plain.bottom, moving.bottom)).toBeGreaterThan(40);

    const cmp = await comps.compare("plate", { reference: "stripes.png", t: 1, height: 200 });
    expect(cmp.png.subarray(1, 4).toString()).toBe("PNG");
    expect(cmp.report).toContain("edge density");
    expect(cmp.report).toContain("Comp minus reference");
  } finally {
    await comps.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("comp_blender renders a scene headless into the comp's assets", async () => {
  test.skip(!findBlender(), "Blender is not installed");
  test.setTimeout(240_000);
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-"));
  const comps = new CompService(dir);
  try {
    const r = await comps.blender("plate", {
      name: "cube",
      script: "import bpy\ns=bpy.context.scene\ns.render.resolution_x,s.render.resolution_y=64,64\ns.render.film_transparent=True\ns.render.filepath=os.path.join(OUT,'cube.png')\nbpy.ops.render.render(write_still=True)\n",
    });
    expect(r.changed).toContain("blender/cube/cube.png");
    expect((await stat(comps.asset("plate", "blender/cube/cube.png"))).size).toBeGreaterThan(100);
    await expect(comps.blender("plate", { script: "raise ValueError('broken scene')" })).rejects.toThrow("broken scene");
  } finally {
    await comps.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the MCP server lists the comp tools and exports a comp into a Lab round", async () => {
  test.setTimeout(120_000);
  const dir = await mkdtemp(join(tmpdir(), "orvane-comp-mcp-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("server/launch.mjs")],
    env: { ...process.env, ORVANE_MCP_STATE_DIR: dir, ORVANE_DATA_DIR: dir, ORVANE_MCP_PORT: "0" } as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "comp-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ["comp_list", "comp_get", "comp_write", "comp_shader", "comp_blender", "comp_encode", "comp_view", "comp_compare", "comp_perf", "comp_export_lab"]) expect(names).toContain(n);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
      if (r.isError) throw Error(r.content[0]?.text);
      return r;
    };
    await call("comp_shader", { id: "bg", glsl: "vec4 plate(vec2 uv,float t,float px){return vec4(uv.x+.5,.2,.4,1.);}", out: "sky.jpg", width: 160, height: 90 });
    await call("comp_write", { id: "bg", name: "Background", layers: [{ id: "sky", kind: "image", src: "sky.jpg" }] });
    await call("uimaker_create", { name: "Theme settings" }).catch(() => undefined);
    const list = (await call("uimaker_list", {})).content[0]!.text!;
    const component = /"id":\s*"([^"]+)"/.exec(list)?.[1];
    expect(component).toBeTruthy();
    await call("uimaker_lab_round", { component, title: "Backgrounds", kind: "new" });
    await call("comp_export_lab", { id: "bg", component, variant: "sky-plate", label: "Sky plate" });
    const round = join(dir, "uimaker", "components", component!, "lab", "r1");
    expect(existsSync(join(round, "assets", "comp-bg", "sky.jpg"))).toBe(true);
    const html = await readFile(join(round, "sky-plate.html"), "utf8");
    expect(html).toContain("mountComp");
    expect(html).toContain("assets/comp-bg/");
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
