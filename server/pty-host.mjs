// Runs the terminals' shells for server/terminal.ts in a process of its own.
//
// node-pty starts a shell synchronously (ConPTY on Windows: tens of ms warm,
// far more on a cold or busy machine), so in the server process every new
// terminal paused every other request. Here only this helper waits. It speaks over the IPC channel:
//   in:  {t:"spawn", id, file, args, options} | {t:"write", id, data}
//        | {t:"resize", id, cols, rows} | {t:"kill", id} | {t:"run", id, file, args, timeout}
//   out: {t:"spawned", id} | {t:"error", id, message} | {t:"data", id, data}
//        | {t:"exit", id, exitCode} | {t:"ran", id, ok, data (base64)}
// It ends its shells and exits when the server goes away.
import { execFile } from "node:child_process";
import * as pty from "node-pty";

const shells = new Map();
const post = (message) => {
  if (process.connected) process.send(message);
};

process.on("message", (message) => {
  const shell = shells.get(message.id);
  switch (message.t) {
    case "spawn": {
      if (shell) return;
      let proc;
      try {
        proc = pty.spawn(message.file, message.args, message.options);
      } catch (error) {
        post({ t: "error", id: message.id, message: error instanceof Error ? error.message : String(error) });
        return;
      }
      shells.set(message.id, proc);
      proc.onData((data) => post({ t: "data", id: message.id, data }));
      proc.onExit(({ exitCode }) => {
        shells.delete(message.id);
        post({ t: "exit", id: message.id, exitCode });
      });
      post({ t: "spawned", id: message.id });
      return;
    }
    case "write":
      try { shell?.write(message.data); } catch { /* Exited. */ }
      return;
    case "resize":
      try { shell?.resize(message.cols, message.rows); } catch { /* Exited. */ }
      return;
    case "kill":
      try { shell?.kill(); } catch { /* Already gone. */ }
      return;
    // A short probe for server/terminal.ts (`wsl -l`, `vswhere`): starting a
    // process is synchronous too, so it happens here rather than in the server.
    case "run":
      execFile(message.file, message.args, { timeout: message.timeout, windowsHide: true, encoding: "buffer", maxBuffer: 1024 * 1024 }, (error, stdout) =>
        post({ t: "ran", id: message.id, ok: !error, data: error ? "" : Buffer.from(stdout).toString("base64") }));
      return;
  }
});

function endAll() {
  for (const shell of shells.values()) {
    try { shell.kill(); } catch { /* Already gone. */ }
  }
  shells.clear();
}
process.on("disconnect", () => {
  endAll();
  process.exit(0);
});
