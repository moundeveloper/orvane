// The Comp app's view of .orvane/comp (server/comp.ts): comps, their assets,
// the shared player, live change events, frame renders and Lab export.
// Local, same-origin only, like the other app APIs. Asset reads stay inside
// each comp's assets folder.
import type { Connect, Plugin } from "vite";
import type { ServerResponse } from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CompService } from "./comp.ts";
import { UiMakerService } from "./uimaker.ts";

const BASE = "/__orvane/comp/";
const PLAYER = fileURLToPath(new URL("./comp-player.js", import.meta.url));
const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".webm": "video/webm", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".gif": "image/gif",
};
const layerPatch = z
  .object({
    id: z.string().min(1).max(60),
    name: z.string().max(60).optional(),
    x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
    opacity: z.number().min(0).max(1).optional(),
    blend: z.enum(["normal", "screen", "multiply", "overlay", "soft-light", "lighten", "darken", "color-dodge", "plus-lighter", "difference", "luminosity"]).optional(),
    depth: z.number().min(0).max(3).optional(),
    visible: z.boolean().optional(),
    filter: z.string().max(200).optional(),
    // the whole motion object; the inspector edits warp, the other kinds pass through unchanged
    motion: z.object({
      drift: z.object({ x: z.number().optional(), y: z.number().optional(), period: z.number().positive() }).optional(),
      sway: z.object({ deg: z.number(), period: z.number().positive(), origin: z.string().max(60).optional() }).optional(),
      pulse: z.object({ min: z.number().min(0).max(1), max: z.number().min(0).max(1), period: z.number().positive() }).optional(),
      scale: z.object({ amount: z.number(), period: z.number().positive() }).optional(),
      warp: z.object({
        amp: z.number().min(-400).max(400).optional(), period: z.number().positive().optional(), waves: z.number().min(0).max(12).optional(),
        angle: z.number().optional(), pin: z.enum(["top", "bottom", "left", "right", "none"]).optional(), shade: z.number().min(0).max(1).optional(),
        grid: z.number().int().min(4).max(96).optional(),
      }).optional(),
    }).strict().optional(),
    before: z.string().max(60).optional(),
  })
  .strict();
const writeSchema = z
  .object({
    patch: z.array(layerPatch).max(80).optional(),
    camera: z.object({ scale: z.number().min(1).max(2), period: z.number().positive().max(600), origin: z.tuple([z.number(), z.number()]).optional(), lift: z.number().min(-200).max(200).optional() }).nullable().optional(),
    grain: z.number().min(0).max(1).optional(),
    vignette: z.number().min(0).max(1).optional(),
  })
  .strict();

export function compApi(directory: string): Plugin {
  let testing = false;
  const services = new Map<string, CompService>();
  const service = (namespace: string) => {
    let s = services.get(namespace);
    if (!s) {
      s = new CompService(testing ? path.join(directory, "tests", namespace) : directory);
      services.set(namespace, s);
    }
    return s;
  };
  let uimaker: UiMakerService | undefined;
  const streams = new Map<string, { clients: Set<ServerResponse>; stop: () => void }>();
  const subscribe = (namespace: string, res: ServerResponse) => {
    let stream = streams.get(namespace);
    if (!stream) {
      const clients = new Set<ServerResponse>();
      const stop = service(namespace).watch((id) => {
        for (const client of clients) client.write(`data: ${JSON.stringify({ type: "comp", id })}\n\n`);
      });
      stream = { clients, stop };
      streams.set(namespace, stream);
    }
    stream.clients.add(res);
    return () => {
      stream.clients.delete(res);
      if (!stream.clients.size) {
        stream.stop();
        streams.delete(namespace);
      }
    };
  };
  const sendFile = async (req: Connect.IncomingMessage, res: ServerResponse, file: string, type: string) => {
    const stat = await fsp.stat(file);
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (range) {
      const start = Number(range[1] || 0), end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes" });
      fs.createReadStream(file).pipe(res);
    }
  };
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    if (!req.url?.startsWith(BASE)) return next();
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control", "no-store");
    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };
    const host = req.headers.host || "",
      protocol = "encrypted" in req.socket ? "https" : "http";
    if (
      !/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) ||
      (req.headers.origin && req.headers.origin !== `${protocol}://${host}`) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")
    )
      return reply(403, { error: "Local, same-origin access is required." });
    const cookie = req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith("orvane-test-workspace="))?.slice("orvane-test-workspace=".length);
    const namespace = testing ? req.headers["x-orvane-test-workspace"] || cookie : "workspace";
    if (typeof namespace !== "string" || !/^[\w-]{1,80}$/.test(namespace)) return reply(400, { error: "An isolated test workspace is required." });
    const comps = service(namespace);
    const url = new URL(req.url, "http://local");
    const parts = url.pathname.slice(BASE.length).split("/").map(decodeURIComponent);
    try {
      if (req.method === "GET") {
        if (parts[0] === "player.js") return sendFile(req, res, PLAYER, "text/javascript");
        if (parts[0] === "list") return reply(200, await comps.list());
        if (parts[0] === "events") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
          res.write(": open\n\n");
          const stop = subscribe(namespace, res);
          req.on("close", stop);
          return;
        }
        if (parts[0] === "c" && parts[1]) return reply(200, { comp: await comps.get(parts[1]), files: await comps.files(parts[1]) });
        if (parts[0] === "a" && parts[1] && parts.length > 2) {
          const file = comps.asset(parts[1], parts.slice(2).join("/"));
          const type = MIME[path.extname(file).toLowerCase()];
          if (!type || !fs.existsSync(file)) return reply(404, { error: "No such asset." });
          return sendFile(req, res, file, type);
        }
        if (parts[0] === "lab-targets") {
          uimaker ??= new UiMakerService(directory);
          const out: { component: string; round: string; title: string }[] = [];
          for (const c of await fsp.readdir(uimaker.components).catch(() => [] as string[])) {
            const round = (await uimaker.labRounds(c).catch(() => [])).find((r) => r.status === "open");
            if (round) out.push({ component: c, round: round.id, title: round.title });
          }
          return reply(200, out);
        }
        return reply(404, { error: "Not found." });
      }
      if (req.method !== "POST") return reply(405, { error: "GET or POST is required." });
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") return reply(415, { error: "JSON is required." });
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += Buffer.byteLength(chunk);
        if (length > 1_000_000) return reply(413, { error: "The request is too large." });
        chunks.push(Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const id = parts[1] ?? "";
      if (parts[0] === "c" && id) {
        const input = writeSchema.parse(body);
        const { camera, ...rest } = input;
        const r = await comps.write(id, { ...rest, ...(camera === null ? { camera: undefined } : camera ? { camera } : {}) });
        return reply(200, { comp: r.comp, missing: r.missing });
      }
      if (parts[0] === "frame" && id) {
        const { t } = z.object({ t: z.number().min(0).max(3600) }).parse(body);
        const comp = await comps.get(id);
        const shot = await comps.view(id, { t, width: comp.width, height: comp.height });
        const rel = `frames/${id}-${t.toFixed(2).replace(".", "_")}s.png`;
        const file = comps.asset(id, rel);
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, shot.png);
        return reply(200, { file: rel, path: file });
      }
      if (parts[0] === "export" && id) {
        const input = z.object({ component: z.string().min(1).max(80), variant: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(80), label: z.string().max(24).optional() }).parse(body);
        uimaker ??= new UiMakerService(directory);
        const round = await uimaker.labRound(input.component);
        const labDir = path.join(uimaker.components, input.component, "lab", round.id);
        const exported = await comps.exportLab(id, labDir, input.variant);
        const written = await uimaker.labWrite(input.component, { variant: input.variant, label: input.label, round: round.id, html: exported.html });
        return reply(200, { ...written, component: input.component });
      }
      return reply(404, { error: "Not found." });
    } catch (error) {
      reply(400, { error: error instanceof z.ZodError ? "Invalid comp request." : error instanceof Error ? error.message : String(error) });
    }
  };
  const close = async () => {
    for (const s of streams.values()) s.stop();
    for (const s of services.values()) await s.close();
  };
  return {
    name: "orvane-comp-api",
    configResolved(config) {
      testing = config.mode === "test-storage";
    },
    configureServer(server) {
      server.middlewares.use(middleware);
      server.httpServer?.once("close", () => void close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
      server.httpServer.once("close", () => void close());
    },
  };
}
