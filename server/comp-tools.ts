import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CompService } from "./comp.ts";
import { UiMakerService } from "./uimaker.ts";

export const compInstructions =
  "Comp (comp_*): compositions built like an After Effects comp for animated backgrounds and motion pieces. comp_write the layer stack; make plates with comp_shader (GLSL rendered offline), comp_blender (3D, headless) or painted layers from Codex through agent_delegate into the comp's assetsDir (comp_get); comp_encode frames into seamless loops; check with comp_view and comp_perf; comp_export_lab puts it in a UI Maker Lab round for the owner.";

const text = (value: unknown) => ({ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });
async function guarded(callback: () => Promise<{ content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] }>) {
  try {
    return await callback();
  } catch (error) {
    return { isError: true, content: [text(error instanceof Error ? error.message : String(error))] };
  }
}
const ok = (v: unknown) => ({ content: [text(v)] });
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).describe("Comp ID, lowercase-dashed");
const motion = z
  .object({
    drift: z.object({ x: z.number().default(0), y: z.number().default(0), period: z.number().positive() }).optional(),
    sway: z.object({ deg: z.number(), period: z.number().positive(), origin: z.string().optional() }).optional(),
    pulse: z.object({ min: z.number().min(0).max(1), max: z.number().min(0).max(1), period: z.number().positive() }).optional(),
    scale: z.object({ amount: z.number(), period: z.number().positive() }).optional(),
    warp: z.object({
      amp: z.number().min(-400).max(400).default(20).describe("Reach of the wave in px at the free edge"),
      period: z.number().positive().default(8),
      waves: z.number().min(0).max(12).default(1.5).describe("Wavelengths across the layer"),
      angle: z.number().default(0).describe("Direction the wave travels, degrees (0 = left to right, 90 = top to bottom)"),
      pin: z.enum(["top", "bottom", "left", "right", "none"]).default("top").describe("Edge that stays fixed"),
      shade: z.number().min(0).max(1).default(0.25).describe("Light and shadow on the folds"),
      grid: z.number().int().min(4).max(96).optional(),
    }).optional(),
  })
  .describe("Periodic motion in seconds: drift (px, sine), sway (skewX degrees), pulse (opacity range), scale (breathing), warp (image layers only: the picture bends on a live GPU mesh like cloth in a breeze, pinned at one edge, seamless when the comp duration is a multiple of its period)");
const layer = z.object({
  id: z.string().min(1).max(60),
  name: z.string().max(60).optional(),
  kind: z.enum(["image", "video", "text", "canvas", "color"]).optional(),
  src: z.string().max(400).optional().describe("Path inside the comp's assets folder"),
  text: z.string().max(400).optional(),
  code: z.string().max(20000).optional().describe("canvas layers: body of function (x, t, W, H, layer) drawing frame t (seconds) on 2D context x"),
  color: z.string().max(60).optional(),
  x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
  opacity: z.number().min(0).max(1).optional(),
  blend: z.enum(["normal", "screen", "multiply", "overlay", "soft-light", "lighten", "darken", "color-dodge", "plus-lighter", "difference", "luminosity"]).optional(),
  depth: z.number().min(0).max(3).optional().describe("Parallax: how much the camera push moves this layer (0 = fixed, 1 = full)"),
  visible: z.boolean().optional(),
  filter: z.string().max(200).optional().describe("CSS filter, e.g. blur(14px) brightness(1.4) for a glow copy"),
  mask: z.string().max(400).optional().describe("CSS mask-image on the layer"),
  style: z.string().max(600).optional().describe("Extra CSS on the layer element (fonts, letter-spacing, color for text)"),
  motion: motion.optional(),
});

/** Registers the Comp tools. Returns a close function. */
export function registerCompTools(server: McpServer, directory: string) {
  const comps = new CompService(directory);
  let uimaker: UiMakerService | undefined;

  server.registerTool("comp_list", {
    description: "List compositions (Comp): ID, name, layer count, size, last update.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => guarded(async () => ok(await comps.list())));

  server.registerTool("comp_get", {
    description: "Read a composition: its layer stack, its asset files with sizes, and assetsDir (absolute). Give assetsDir to agent_delegate briefs so generated images land in the comp.",
    inputSchema: { id },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ id }) => guarded(async () => ok({ comp: await comps.get(id), assetsDir: comps.assets(id), files: await comps.files(id) })));

  server.registerTool("comp_write", {
    description: [
      "Create or update a composition: a stack of layers drawn bottom to top on a width×height stage (default 1920×1080), like an After Effects comp.",
      "Layers: image (PNG/JPG/WebP, alpha kept), video (seamless WebM loop), text, canvas (live JS drawing per frame), color. Each has x, y, w, h in stage px, opacity, blend (screen for light on black, multiply, overlay...), depth for parallax under the camera push, filter (blur/brightness for glow copies), mask, and periodic motion.",
      "Send layers to replace the whole stack, or patch to change, add (needs kind), reorder (before: layer id) or remove (remove: true) layers by id.",
      "camera {scale, period, origin:[x,y], lift} pushes in and out over period seconds; grain (0-1) adds animated film grain; vignette (0-1). Returns missing asset files, if any.",
    ].join(" "),
    inputSchema: {
      id,
      name: z.string().max(80).optional(),
      width: z.number().int().min(64).max(7680).optional(),
      height: z.number().int().min(64).max(4320).optional(),
      duration: z.number().positive().max(600).optional().describe("Loop length in seconds (scrub range)"),
      background: z.string().max(60).optional(),
      camera: z.object({ scale: z.number().min(1).max(2), period: z.number().positive(), origin: z.tuple([z.number(), z.number()]).optional(), lift: z.number().optional() }).nullable().optional(),
      grain: z.number().min(0).max(1).optional(),
      vignette: z.number().min(0).max(1).optional(),
      layers: z.array(layer.extend({ kind: z.enum(["image", "video", "text", "canvas", "color"]) })).max(80).optional(),
      patch: z.array(layer.extend({ remove: z.boolean().optional(), before: z.string().optional() })).max(80).optional(),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ id, camera, ...input }) => guarded(async () => {
    const r = await comps.write(id, { ...input, ...(camera === null ? { camera: undefined } : camera ? { camera: camera as never } : {}) } as never);
    return ok({ id, layers: r.comp.layers.map((l) => `${l.id} (${l.kind}${l.blend && l.blend !== "normal" ? ", " + l.blend : ""})`), assetsDir: r.assetsDir, missing: r.missing });
  }));

  server.registerTool("comp_shader", {
    description: [
      "Render a GLSL plate offline in Chrome on this machine's GPU (falls back to other backends if the driver chokes) and save it into the comp's assets.",
      "Write `vec4 plate(vec2 uv, float t, float px)`: uv is design space with the frame height spanning -0.5..0.5 and y up (x spans ±aspect/2), t runs 0..1 over the loop, px is one pixel in uv units; return straight (not premultiplied) RGBA.",
      "Helpers already defined: h2(ivec2) hash, h1(float), vn(vec2[,ivec2 period]) value noise, fbm(vec2,[ivec2 period,] int octaves), stars(uv, cellsPerUnit, probability, px).",
      "For a seamless loop translate periodic noise by whole periods over t (fbm with a period), never by fractions. rect [x0,y0,x1,y1] renders only part of design space (e.g. a region around one element at the same scale).",
      "frames=1 with out .png/.jpg/.webp gives a still (supersampled 2x); frames>1 with out .webm/.mp4 gives a loop and reports the seam (seamless when the last→first difference is close to a normal frame step).",
      "inputs {name: asset path} gives the shader images from the comp's assets as `uniform sampler2D name` (straight alpha, mipmapped, clamped) with `vec2 name_size` in pixels; sample with texture(name, st) where st is 0..1 with y up. rectST(uv) maps uv to 0..1 across rect, so texture(name, rectST(uv)) lays an image over the rendered area: use it to warp painted plates, mirror and ripple a reflection, or bake glow from a layer.",
    ].join(" "),
    inputSchema: {
      id,
      glsl: z.string().min(20).max(60000),
      out: z.string().min(1).max(200).describe("Output file inside assets, e.g. plates/sky.jpg or loops/hole.webm"),
      width: z.number().int().min(16).max(4096),
      height: z.number().int().min(16).max(4096),
      frames: z.number().int().min(1).max(1800).optional(),
      fps: z.number().int().min(1).max(60).optional(),
      rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
      supersample: z.number().min(1).max(3).optional(),
      crf: z.number().int().min(10).max(50).optional(),
      alpha: z.boolean().optional().describe("Keep alpha (WebP still or VP9 with alpha)"),
      inputs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,30}$/), z.string().min(1).max(400)).optional()
        .describe("Images from the comp's assets as sampler2D uniforms, e.g. {\"drape\": \"plates/drape.webp\"}"),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ id, ...o }) => guarded(async () => ok(await comps.shader(id, o))));

  server.registerTool("comp_blender", {
    description: [
      "Run a Blender Python script headless (blender -b --factory-startup) for 3D plates: terrain, monoliths, volumetric fog, lit geometry, camera moves.",
      "The script gets ASSETS (the comp's assets folder) and OUT (assets/blender/<name>, created fresh) as globals. Build the scene with bpy, set scene.render.filepath under OUT and render (bpy.ops.render.render(write_still=True) or animation=True for frames).",
      "Use film_transparent for alpha layers, view layer passes (mist, depth) as separate renders when compositing needs them, and EEVEE or Cycles with few samples plus denoise: this PC has Intel Iris Xe graphics, so keep scenes light. Encode frame folders with comp_encode.",
      "Returns changed files and the log tail. A Python error fails the call with its traceback.",
    ].join(" "),
    inputSchema: {
      id,
      script: z.string().min(10).max(100000),
      name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional().describe("Output subfolder name under assets/blender"),
      blend: z.string().max(200).optional().describe("Open this .blend from assets first"),
      timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ id, ...o }) => guarded(async () => ok(await comps.blender(id, o))));

  server.registerTool("comp_encode", {
    description: "Encode a folder of PNG frames (inside assets, or an absolute path) into a still or loop: .webm (VP9, alpha optional), .mp4 (H.264), or .png/.jpg/.webp from the first frame. Reports bytes and the loop seam (last→first difference against a normal frame step).",
    inputSchema: {
      id,
      frames: z.string().min(1).max(400),
      out: z.string().min(1).max(200),
      fps: z.number().int().min(1).max(60).optional(),
      width: z.number().int().min(16).max(4096).optional(),
      height: z.number().int().min(16).max(4096).optional(),
      crf: z.number().int().min(10).max(50).optional(),
      alpha: z.boolean().optional(),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ id, ...o }) => guarded(async () => ok(await comps.encode(id, o))));

  server.registerTool("comp_view", {
    description: "Render the composition at time t (seconds) as a PNG, drawn by the same player the Comp app and Lab exports use. Videos are seeked to t, motion and camera evaluated at t. Look at several t values to judge motion.",
    inputSchema: { id, t: z.number().min(0).max(3600).optional(), width: z.number().int().min(200).max(2400).optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ id, t, width }) => guarded(async () => {
    const r = await comps.view(id, { t, width });
    return { content: [text(`${id} at t=${t ?? 0}s${r.errors.length ? "\nPage errors:\n" + r.errors.slice(0, 5).join("\n") : ""}`), { type: "image" as const, data: r.png.toString("base64"), mimeType: "image/png" }] };
  }));

  server.registerTool("comp_compare", {
    description: [
      "Compare the composition at time t with a reference image (a path inside the comp's assets, e.g. _ref.png): returns the two side by side at the same height and numbers that catch style drift.",
      "Numbers for each: mean brightness, contrast (luminance spread), saturation, share of dark / mid / light pixels, mean hue of saturated pixels, edge density (how much fine detail and texture there is), and a 6-colour palette; then the differences.",
      "Use it after comp_view to check the comp still has the reference's palette, key and finish (e.g. a painting with soft gradients has a much lower edge density than a photographic plate).",
    ].join(" "),
    inputSchema: {
      id,
      reference: z.string().min(1).max(400).describe("Reference image inside the comp's assets"),
      t: z.number().min(0).max(3600).optional(),
      height: z.number().int().min(200).max(1080).optional().describe("Height of each side, default 540"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ id, reference, t, height }) => guarded(async () => {
    const r = await comps.compare(id, { reference, t, height });
    return { content: [text(r.report), { type: "image" as const, data: r.png.toString("base64"), mimeType: "image/png" }] };
  }));

  server.registerTool("comp_perf", {
    description: "Play the composition in headless Chrome on this PC's GPU for a few seconds and report frame rate (fps, median and 95th percentile frame time in ms). The PC has Intel Iris Xe graphics; aim for a steady 60 fps (16.7 ms).",
    inputSchema: { id, seconds: z.number().min(1).max(15).optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ id, seconds }) => guarded(async () => ok(await comps.perf(id, seconds))));

  server.registerTool("comp_export_lab", {
    description: "Put the composition into a UI Maker Lab round as a variant: a self-contained player page (Space pauses) plus a copy of the assets it uses, so the owner can compare it with other variants. Uses the open round unless round is given.",
    inputSchema: {
      id,
      component: z.string().min(1).max(80).describe("UI Maker component ID"),
      variant: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(80),
      round: z.string().max(80).optional(),
      label: z.string().max(24).optional(),
      about: z.string().max(2000).optional(),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ id, component, variant, round, label, about }) => guarded(async () => {
    uimaker ??= new UiMakerService(directory);
    const r = await uimaker.labRound(component, round);
    const labDir = path.join(uimaker.components, component, "lab", r.id);
    const exported = await comps.exportLab(id, labDir, variant);
    const written = await uimaker.labWrite(component, { variant, label, about, round: r.id, html: exported.html });
    return ok({ ...written, assets: exported.files, assetBytes: exported.bytes });
  }));

  return async () => { await comps.close(); };
}
