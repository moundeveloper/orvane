// Slow-frame log written by src/perfRecorder.ts: one JSON line per frame
// that blocked the window, kept in <data>/perf-log.jsonl so a freeze the
// owner saw can be read back afterwards. Local and same-origin only, like the
// other APIs; capped, the older half dropped when it fills; off in tests.
import type { Connect, Plugin } from "vite";
import { appendFile, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LIMIT = 5 * 1024 * 1024;

export function perfLogApi(directory: string): Plugin {
  let testing = false;
  const file = join(directory, "perf-log.jsonl");
  let writing = Promise.resolve();
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    if (req.url?.split("?")[0] !== "/__orvane/perf-log") return next();
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control", "no-store");
    const reply = (status: number) => {
      res.statusCode = status;
      res.end();
    };
    const host = req.headers.host || "";
    if (
      !/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) ||
      (req.headers.origin && req.headers.origin !== `http://${host}`) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      req.headers["sec-fetch-site"] === "same-site" ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")
    )
      return reply(403);
    if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0] !== "application/json") return reply(405);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req) {
      length += Buffer.byteLength(chunk);
      if (length > 512_000) return reply(413);
      chunks.push(Buffer.from(chunk));
    }
    if (testing) return reply(204);
    let entries: unknown;
    try {
      entries = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(400);
    }
    if (!Array.isArray(entries) || entries.length > 500) return reply(400);
    const lines = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    writing = writing
      .then(async () => {
        const size = await stat(file).then((info) => info.size, () => 0);
        if (size + lines.length > LIMIT) {
          const text = await readFile(file, "utf8").catch(() => "");
          await writeFile(file, text.slice(text.indexOf("\n", text.length / 2) + 1));
        }
        await appendFile(file, lines);
      })
      .catch(() => {});
    reply(204);
  };
  return {
    name: "orvane-perf-log",
    configResolved(config) {
      testing = config.mode === "test-storage";
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
