import { test, expect } from "@playwright/test";
import { connectMcpBridge, type BridgeRequest } from "../src/mcpBridge";

// Two MCP servers (two AI sessions) connected to one Orvane window. A slow page
// or agent command from one session must not hold up the other session's
// agent_delegate / browser commands (the MCP server gives up after 15 s), while
// workspace commands from different sessions still run one at a time.

type Sent = { id: string; ok: boolean; at: number };
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: Sent[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: () => void;
  constructor(public url: URL) {
    FakeSocket.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) {
    const message = JSON.parse(data);
    if (message.type === "result") this.sent.push({ id: message.id, ok: message.ok, at: Date.now() });
  }
  close() {
    this.readyState = 3;
  }
  command(id: string, command: BridgeRequest) {
    this.onmessage?.({ data: JSON.stringify({ type: "command", id, command }) });
  }
  async reply(id: string) {
    await expect.poll(() => this.sent.find((s) => s.id === id), { timeout: 5000 }).toBeTruthy();
    return this.sent.find((s) => s.id === id)!;
  }
}

const status = (runId: string): BridgeRequest => ({
  run: { kind: "agent-delegation", request: { action: "status", runId } },
} as BridgeRequest);

test.beforeEach(() => {
  FakeSocket.all = [];
  const g = globalThis as Record<string, unknown>;
  g.WebSocket = FakeSocket;
  g.location = { origin: "http://localhost:5173" };
  g.document = { title: "Orvane" };
  g.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      available: true,
      bridges: [
        { url: "ws://127.0.0.1:41001/workspace", token: "a" },
        { url: "ws://127.0.0.1:41002/workspace", token: "b" },
      ],
    }),
  });
});

async function bridge(execute: (command: BridgeRequest) => Promise<unknown>) {
  const handle = connectMcpBridge({ writable: () => true, revision: () => 1, execute: (command) => execute(command) });
  await expect.poll(() => FakeSocket.all.length).toBe(2);
  return { handle, a: FakeSocket.all[0]!, b: FakeSocket.all[1]! };
}

test("a slow agent or page command in one MCP session does not delay another session", async () => {
  const slowRun = "11111111-1111-4111-8111-111111111111";
  const { handle, a, b } = await bridge(async (command) => {
    const run = command.run as { request?: { runId?: string } } | undefined;
    if (run?.request?.runId === slowRun) await new Promise((r) => setTimeout(r, 2500));
    return {};
  });
  try {
    const started = Date.now();
    a.command("a1", status(slowRun));
    b.command("b1", status("22222222-2222-4222-8222-222222222222"));
    const fast = await b.reply("b1");
    expect(fast.ok).toBe(true);
    expect(fast.at - started).toBeLessThan(1000);
    expect((await a.reply("a1")).at - started).toBeGreaterThanOrEqual(2400);
  } finally {
    handle.close();
  }
});

test("workspace commands from different MCP sessions still run one at a time", async () => {
  let active = 0, overlapped = false;
  const { handle, a, b } = await bridge(async () => {
    active++;
    if (active > 1) overlapped = true;
    await new Promise((r) => setTimeout(r, 300));
    active--;
    return {};
  });
  try {
    a.command("a1", { recovery: "preview" });
    b.command("b1", { recovery: "preview" });
    const first = await a.reply("a1"), second = await b.reply("b1");
    expect(overlapped).toBe(false);
    expect(second.at - first.at).toBeGreaterThanOrEqual(250);
  } finally {
    handle.close();
  }
});
