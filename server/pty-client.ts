// Terminal shells run in server/pty-host.mjs, a helper process, so starting
// one (synchronous in node-pty and ConPTY) no longer pauses the server. `spawnShell` gives the subset of node-pty's IPty that
// server/terminal.ts uses.
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface Shell {
  cols: number;
  rows: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
}
type Options = { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> };
type Entry = {
  data: ((data: string) => void)[];
  exit: ((event: { exitCode: number }) => void)[];
  started?: { resolve(): void; reject(error: Error): void };
  exited?: number;
  buffered: string[];
};

let host: ChildProcess | undefined;
let nextId = 0;
const entries = new Map<string, Entry>();
const runs = new Map<string, (output: Buffer | null) => void>();

function connect() {
  if (host) return host;
  const child = fork(fileURLToPath(new URL("./pty-host.mjs", import.meta.url)), [], {
    execArgv: [],
    serialization: "json",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    windowsHide: true,
  });
  host = child;
  child.on("message", (message: { t: string; id: string; data?: string; message?: string; exitCode?: number; ok?: boolean }) => {
    if (message.t === "ran") {
      const done = runs.get(message.id);
      runs.delete(message.id);
      done?.(message.ok ? Buffer.from(message.data || "", "base64") : null);
      return;
    }
    const entry = entries.get(message.id);
    if (!entry) return;
    switch (message.t) {
      case "spawned":
        entry.started?.resolve();
        entry.started = undefined;
        return;
      case "error":
        entries.delete(message.id);
        entry.started?.reject(Error(message.message || "The shell could not start."));
        return;
      case "data":
        // Output can arrive before onData is attached by the caller.
        if (entry.data.length) for (const listener of entry.data) listener(message.data!);
        else entry.buffered.push(message.data!);
        return;
      case "exit":
        entries.delete(message.id);
        entry.exited = message.exitCode ?? 0;
        for (const listener of entry.exit) listener({ exitCode: entry.exited });
        return;
    }
  });
  child.on("exit", () => {
    if (host === child) host = undefined;
    for (const [id, done] of runs) {
      runs.delete(id);
      done(null);
    }
    // The helper went away: its shells went with it.
    for (const [id, entry] of entries) {
      entries.delete(id);
      entry.started?.reject(Error("The terminal host stopped."));
      entry.exited = -1;
      for (const listener of entry.exit) listener({ exitCode: -1 });
    }
  });
  child.on("error", () => {});
  return child;
}

function post(message: unknown) {
  if (host?.connected) host.send(message as object);
}

export function spawnShell(file: string, args: string[] | string, options: Options): Promise<Shell> {
  const id = `p${++nextId}`;
  const entry: Entry = { data: [], exit: [], buffered: [] };
  entries.set(id, entry);
  const shell: Shell = {
    cols: options.cols,
    rows: options.rows,
    write: (data) => post({ t: "write", id, data }),
    resize(cols, rows) {
      shell.cols = cols;
      shell.rows = rows;
      post({ t: "resize", id, cols, rows });
    },
    kill: () => post({ t: "kill", id }),
    onData(listener) {
      entry.data.push(listener);
      for (const data of entry.buffered.splice(0)) listener(data);
    },
    onExit(listener) {
      if (entry.exited !== undefined) listener({ exitCode: entry.exited });
      else entry.exit.push(listener);
    },
  };
  return new Promise((resolve, reject) => {
    entry.started = { resolve: () => resolve(shell), reject };
    connect().send({ t: "spawn", id, file, args, options });
  });
}

/** Runs a short command in the helper; its output, or null on failure. */
export function runInHost(file: string, args: string[], timeout: number): Promise<Buffer | null> {
  const id = `r${++nextId}`;
  return new Promise((resolve) => {
    runs.set(id, resolve);
    connect().send({ t: "run", id, file, args, timeout });
  });
}

/** Shells end with the server. */
process.once("exit", () => host?.kill());
