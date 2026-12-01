// EventSource over the page's one shared WebSocket (server/event-socket.ts).
//
// Each EventSource holds one of the six connections Chromium opens per
// origin for as long as it lives, so a few open streams left ordinary
// requests queued behind slow ones. SharedEventSource behaves like
// EventSource for what Orvane uses (message and named events, onopen /
// onmessage / onerror, readyState, reconnect with `retry:` and Last-Event-ID)
// while every stream shares one socket.

const SOCKET_PATH = "/__orvane/events";
const DEFAULT_RETRY = 3000;

type Frame =
  | { id: string; kind: "open" }
  | { id: string; kind: "event"; event: string; data: string; lastEventId: string }
  | { id: string; kind: "retry"; ms: number }
  | { id: string; kind: "end" }
  | { id: string; kind: "fail"; status?: number };

let socket: WebSocket | undefined;
let socketOpen = false;
let reconnect: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let nextId = 0;
const streams = new Map<string, SharedEventSource>();

function connect() {
  if (socket || !streams.size) return;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${SOCKET_PATH}`);
  socket = ws;
  ws.onopen = () => {
    socketOpen = true;
    failures = 0;
    for (const stream of streams.values()) stream._request();
  };
  ws.onmessage = ({ data }) => {
    let frame: Frame;
    try {
      frame = JSON.parse(String(data));
    } catch {
      return;
    }
    streams.get(frame.id)?._frame(frame);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = undefined;
    socketOpen = false;
    // Like a dropped EventSource: each stream reports the loss and waits.
    for (const stream of streams.values()) stream._lost();
    if (streams.size) {
      clearTimeout(reconnect);
      reconnect = setTimeout(connect, Math.min(10_000, 500 * 2 ** failures++));
    }
  };
}

/** No stream left: let the socket go (a new stream opens a new one). */
function release() {
  if (streams.size || !socket) return;
  const ws = socket;
  socket = undefined;
  socketOpen = false;
  clearTimeout(reconnect);
  ws.close();
}

function send(value: unknown) {
  if (socket && socketOpen) socket.send(JSON.stringify(value));
}

export class SharedEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly url: string;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private readonly id = `s${++nextId}`;
  private retry = DEFAULT_RETRY;
  private lastEventId = "";
  private waiting: ReturnType<typeof setTimeout> | undefined;
  constructor(url: string) {
    super();
    this.url = url;
    streams.set(this.id, this);
    if (socketOpen) this._request();
    else connect();
  }
  close() {
    if (this.readyState === 2) return;
    this.readyState = 2;
    clearTimeout(this.waiting);
    streams.delete(this.id);
    send({ op: "close", id: this.id });
    release();
  }
  /** @internal Ask the server to open (or reopen) this stream. */
  _request() {
    if (this.readyState === 2) return;
    clearTimeout(this.waiting);
    this.waiting = undefined;
    this.readyState = 0;
    send({ op: "open", id: this.id, url: this.url, ...(this.lastEventId ? { lastEventId: this.lastEventId } : {}) });
  }
  /** @internal */
  _frame(frame: Frame) {
    if (this.readyState === 2) return;
    switch (frame.kind) {
      case "open":
        this.readyState = 1;
        this.fire(new Event("open"));
        return;
      case "event": {
        this.lastEventId = frame.lastEventId;
        if (this.readyState !== 1) return;
        this.fire(new MessageEvent(frame.event, { data: frame.data, lastEventId: frame.lastEventId, origin: location.origin }));
        return;
      }
      case "retry":
        this.retry = frame.ms;
        return;
      case "end":
        // The server ended the stream: reconnect after `retry`, as EventSource does.
        this.readyState = 0;
        this.fire(new Event("error"));
        if (this.readyState === 0 && !this.waiting)
          this.waiting = setTimeout(() => this._request(), this.retry);
        return;
      case "fail":
        // Refused (not found, not a stream): EventSource gives up for good.
        this.readyState = 2;
        streams.delete(this.id);
        this.fire(new Event("error"));
        release();
        return;
    }
  }
  /** @internal The socket dropped; it reopens every stream when it is back. */
  _lost() {
    if (this.readyState === 2) return;
    clearTimeout(this.waiting);
    this.waiting = undefined;
    this.readyState = 0;
    this.fire(new Event("error"));
  }
  private fire(event: Event) {
    const handler = event.type === "open" ? this.onopen : event.type === "message" ? this.onmessage : event.type === "error" ? this.onerror : null;
    handler?.call(this, event as MessageEvent);
    this.dispatchEvent(event);
  }
}
