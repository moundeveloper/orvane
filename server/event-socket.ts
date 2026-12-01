// One WebSocket that carries every live event stream of a page.
//
// Chromium opens at most six HTTP/1.1 connections per origin, and each
// EventSource holds one for as long as it is open (File Explorer folder
// watches, UI Maker, Comp, a running agent turn). With a few open, ordinary
// requests queued behind slow ones and the whole workspace seemed to freeze.
// Here the page opens its streams through this socket instead: each one is
// fetched by the server from its usual endpoint (Node has no such limit) and
// its events are relayed. The endpoints themselves are unchanged.
//
// Page -> server: {op:"open", id, url, lastEventId?} | {op:"close", id}
// Server -> page: {id, kind:"open"} | {id, kind:"event", event, data, lastEventId}
//                 | {id, kind:"retry", ms} | {id, kind:"end"} | {id, kind:"fail", status}
import type { Plugin } from "vite";
import { request as httpRequest, type ClientRequest, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";

export const EVENT_SOCKET_PATH = "/__orvane/events";
/** The stream endpoints a page may open here. */
const STREAMS = [
  "/__orvane/files/watch",
  "/__orvane/uimaker/events",
  "/__orvane/comp/events",
  "/__orvane/agents/run-events",
];
const MAX_STREAMS = 500;

function local(req: IncomingMessage) {
  const host = req.headers.host || "";
  return (
    /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) &&
    // A WebSocket always sends its page's origin: it must be Orvane's own.
    req.headers.origin === `http://${host}` &&
    req.headers["sec-fetch-site"] !== "cross-site" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")
  );
}

export function allowedStream(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 4096 || !url.startsWith("/")) return false;
  const path = url.split("?")[0]!;
  return STREAMS.includes(path);
}

/** Reads `text/event-stream` bytes and reports each dispatched event. */
export function eventStreamParser(on: {
  event(type: string, data: string, lastEventId: string): void;
  retry(ms: number): void;
}) {
  let buffer = "", data: string[] = [], type = "", lastEventId = "";
  let first = true;
  return (chunk: string) => {
    buffer += chunk;
    if (first) {
      first = false;
      if (buffer.charCodeAt(0) === 0xfeff) buffer = buffer.slice(1);
    }
    let end: number;
    while ((end = buffer.search(/\r\n|\r|\n/)) >= 0) {
      // A lone "\r" at the end may be the first half of "\r\n".
      if (buffer[end] === "\r" && end === buffer.length - 1) break;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (buffer.startsWith("\r\n", end) ? 2 : 1));
      if (!line) {
        if (data.length) on.event(type || "message", data.join("\n"), lastEventId);
        data = [];
        type = "";
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") data.push(value);
      else if (field === "event") type = value;
      else if (field === "id" && !value.includes("\0")) lastEventId = value;
      else if (field === "retry" && /^\d+$/.test(value)) on.retry(Number(value));
    }
  };
}

function attach(http: Server | null | undefined) {
  if (!http) return;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  http.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url || "").split("?")[0] !== EVENT_SOCKET_PATH) return;
    if (!local(req)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws, req));
  });
}

function serve(ws: WebSocket, upgrade: IncomingMessage) {
  const streams = new Map<string, ClientRequest>();
  const send = (value: unknown) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(value));
  };
  // The page's own identity goes with each stream request, so the endpoint
  // sees the same origin, cookies and test workspace as a direct request.
  const forwarded: Record<string, string> = {
    host: upgrade.headers.host!,
    origin: upgrade.headers.origin!,
    "sec-fetch-site": "same-origin",
    accept: "text/event-stream",
    "cache-control": "no-store",
  };
  for (const name of ["cookie", "x-orvane-test-workspace", "user-agent"])
    if (typeof upgrade.headers[name] === "string") forwarded[name] = upgrade.headers[name] as string;
  const target = { host: upgrade.socket.localAddress, port: upgrade.socket.localPort };

  function open(id: string, url: string, lastEventId?: string) {
    streams.get(id)?.destroy();
    const headers = { ...forwarded, ...(lastEventId ? { "last-event-id": lastEventId } : {}) };
    const call = httpRequest({ ...target, path: url, method: "GET", headers, agent: false }, (res) => {
      const type = String(res.headers["content-type"] || "").split(";")[0]!.trim();
      if (res.statusCode !== 200 || type !== "text/event-stream") {
        res.resume();
        streams.delete(id);
        send({ id, kind: "fail", status: res.statusCode });
        return;
      }
      send({ id, kind: "open" });
      res.setEncoding("utf8");
      const parse = eventStreamParser({
        event: (event, data, last) => send({ id, kind: "event", event, data, lastEventId: last }),
        retry: (ms) => send({ id, kind: "retry", ms }),
      });
      res.on("data", parse);
      // Ended or cut off: either way the page reconnects, as EventSource does.
      res.on("close", () => {
        if (streams.get(id) !== call) return;
        streams.delete(id);
        send({ id, kind: "end" });
      });
      res.on("error", () => {});
    });
    call.on("error", () => {
      if (streams.get(id) !== call) return;
      streams.delete(id);
      send({ id, kind: "end" });
    });
    call.end();
    streams.set(id, call);
  }

  ws.on("message", (raw) => {
    let message: { op?: unknown; id?: unknown; url?: unknown; lastEventId?: unknown };
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (typeof message.id !== "string" || message.id.length > 100) return;
    if (message.op === "close") {
      streams.get(message.id)?.destroy();
      streams.delete(message.id);
      return;
    }
    if (message.op !== "open") return;
    if (!allowedStream(message.url) || (!streams.has(message.id) && streams.size >= MAX_STREAMS)) {
      send({ id: message.id, kind: "fail", status: 403 });
      return;
    }
    open(
      message.id,
      message.url,
      typeof message.lastEventId === "string" && message.lastEventId.length <= 1000 ? message.lastEventId : undefined,
    );
  });
  ws.on("close", () => {
    for (const call of streams.values()) call.destroy();
    streams.clear();
  });
}

export function eventSocketApi(): Plugin {
  return {
    name: "orvane-event-socket",
    configureServer(server) {
      attach(server.httpServer as Server | null);
    },
    configurePreviewServer(server) {
      attach(server.httpServer as Server | null);
    },
  };
}
