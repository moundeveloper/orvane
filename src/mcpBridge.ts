import { batchSchema, runSchema, type Command, type RunRequest } from "./automation";
import { uid } from "./model";

export type BridgeRequest = {
  commands?: Command[];
  recovery?: "preview" | "restore";
  run?: RunRequest;
};
/** Run kinds that never read or change the workspace (see executeMcp). */
const OWN_LANE = new Set(["browser", "agent-delegation", "host-browser"]);
export function connectMcpBridge(options: {
  writable: () => boolean;
  revision: () => number;
  execute: (
    command: BridgeRequest,
    revision: string,
    expected?: string,
  ) => Promise<unknown>;
}) {
  const id = uid();
  // One socket per running MCP server (Claude Desktop, Claude Code, Codex...).
  const sockets = new Map<string, WebSocket>();
  let timer: ReturnType<typeof setTimeout> | undefined,
    closed = false;
  let queue = Promise.resolve();
  const responses = new Map<string, string>();
  const revision = () => `${id}:${options.revision()}`;
  function schedule() {
    if (!closed) timer = setTimeout(() => void connect(), 2000);
  }
  async function connect() {
    if (closed) return;
    if (!options.writable()) {
      schedule();
      return;
    }
    try {
      const response = await fetch("/__orvane/mcp", {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
        credentials: "same-origin",
      });
      // A static deployment has no local MCP discovery endpoint.
      if (response.status === 404) return;
      if (!response.ok) {
        schedule();
        return;
      }
      const config = await response.json();
      const bridges: { url?: string; token?: unknown }[] = !config.available
        ? []
        : Array.isArray(config.bridges)
          ? config.bridges
          : [config];
      for (const bridge of bridges) {
        if (typeof bridge.url !== "string" || sockets.has(bridge.url)) continue;
        open(bridge.url, bridge.token);
      }
    } catch {
      /* Discovery failed; try again shortly. */
    }
    schedule();
  }
  function open(address: string, token: unknown) {
    {
      const url = new URL(address);
      if (
        url.protocol !== "ws:" ||
        url.hostname !== "127.0.0.1" ||
        url.pathname !== "/workspace" ||
        typeof token !== "string" ||
        !options.writable() ||
        closed
      )
        return;
      const connection = new WebSocket(url, ["orvane", token]);
      sockets.set(address, connection);
      connection.onopen = () => {
        if (!options.writable() || closed) {
          connection.close();
          return;
        }
        connection.send(
          JSON.stringify({
            type: "hello",
            session: {
              id,
              origin: location.origin,
              title: document.title || "Orvane",
            },
          }),
        );
      };
      connection.onerror = () => connection.close();
      connection.onclose = () => {
        if (sockets.get(address) === connection) sockets.delete(address);
      };
      // Commands that act in pages or start agent sessions never touch the
      // workspace, so they wait only behind this MCP server's own commands. A
      // slow page in one AI session must not hold up every other session's
      // commands until the server's 15 s timeout expires.
      let lane = Promise.resolve();
      connection.onmessage = (event) => {
        let request: {
          type: string;
          id: string;
          command: BridgeRequest;
          expectedRevision?: string;
        };
        try {
          request = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (request.type !== "command" || typeof request.id !== "string")
          return;
        const own = OWN_LANE.has(request.command?.run?.kind ?? "");
        const next = (own ? lane : queue)
          .then(async () => {
            const cached = responses.get(request.id);
            if (cached) {
              if (connection.readyState === WebSocket.OPEN)
                connection.send(cached);
              return;
            }
            let reply: unknown;
            try {
              if (closed || connection.readyState !== WebSocket.OPEN || !options.writable())
                throw Error(
                  "This tab no longer owns editing. Call workspace_status to find the editing tab.",
                );
              if (
                request.expectedRevision !== undefined &&
                request.expectedRevision !== revision()
              )
                throw Error(
                  "The workspace changed since it was read. Read it again before applying this edit.",
                );
              if (request.command.commands)
                request.command.commands = batchSchema.parse(
                  request.command.commands,
                );
              else if (request.command.run)
                request.command.run = runSchema.parse(request.command.run);
              else if (
                request.command.recovery !== "preview" &&
                request.command.recovery !== "restore"
              )
                throw Error("Invalid MCP command.");
              const data = await options.execute(
                request.command,
                revision(),
                request.expectedRevision,
              );
              reply = {
                type: "result",
                id: request.id,
                ok: true,
                data: { revision: revision(), ...(data as object) },
              };
            } catch (error) {
              reply = {
                type: "result",
                id: request.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              };
            }
            const serialized = JSON.stringify(reply);
            const remembered =
              serialized.length <= 128000
                ? serialized
                : JSON.stringify({
                    type: "result",
                    id: request.id,
                    ok: false,
                    error:
                      "This request was already processed. Its large response was not cached; read the current workspace with a new request instead of replaying a mutation.",
                  });
            responses.set(request.id, remembered);
            if (responses.size > 50)
              responses.delete(responses.keys().next().value!);
            if (connection.readyState === WebSocket.OPEN)
              connection.send(serialized);
          })
          .catch(() => {
            /* Every command has its own error response; keep the queue usable. */
          });
        if (own) lane = next;
        else queue = next;
      };
    }
  }
  void connect();
  return {
    relinquish() {
      for (const socket of sockets.values()) socket.close();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      for (const socket of sockets.values()) socket.close();
      sockets.clear();
    },
  };
}
