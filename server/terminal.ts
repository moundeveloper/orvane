// Real terminals for the Terminal app: each pane is a pseudo-console
// (node-pty; ConPTY on Windows) streamed live over a WebSocket at
// /__orvane/terminal. Sessions outlive the page, so reloading Orvane keeps
// running shells and replays their recent output; a session nobody has
// watched for SESSION_IDLE_MS ends. Same-origin loopback requests only.
//
// Profiles are the shells found on this machine: Command Prompt, Windows
// PowerShell, PowerShell 7, Git Bash, WSL distributions, Visual Studio
// developer shells and the custom profiles in Windows Terminal's settings.
import type { Plugin } from "vite";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { readFile, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { runInHost, spawnShell, type Shell } from "./pty-client.ts";
import { claimLogin, LOGIN_PREFIX } from "./claude-login.ts";

export interface TerminalProfile {
  id: string;
  name: string;
  /** What kind of shell, for its icon. */
  kind: "cmd" | "powershell" | "bash" | "wsl" | "other";
  file: string;
  /** An array, or (Windows) a raw command-line string. */
  args: string[] | string;
  cwd?: string;
  source: "detected" | "windows-terminal" | "visual-studio";
}

const PATH = "/__orvane/terminal";
const SESSION_IDLE_MS = 15 * 60 * 1000;
const SCROLLBACK_CHARS = 1_000_000;
const MAX_INPUT = 1_000_000;

// Leave line editing with PSReadLine so predictions and completion only appear
// while the shell is reading a command. Older versions still offer native Tab.
const powerShellStartup = `
& {
  # Report the folder at every prompt (stripped from the output) so Orvane
  # can pin a split's current folder in one click. The original prompt runs
  # first, so it still sees the last command's $?.
  $orvanePrompt = $function:prompt
  Set-Item function:global:prompt -Value {
    $text = & $orvanePrompt
    $location = Get-Location
    if ($location.Provider.Name -eq 'FileSystem') {
      $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($location.ProviderPath))
      [Console]::Write(([string][char]27) + ']627;orvane;' + $env:ORVANE_TERMINAL_PIN + ';cwd:' + $encoded + [char]7)
    }
    $text
  }.GetNewClosure()
  $options = Get-Command Set-PSReadLineOption -ErrorAction Ignore
  if (!$options) { return }
  # Let PSReadLine edit the command as usual, then consume an exact "pin"
  # before it reaches the shell's command execution or history.
  $enter = Get-PSReadLineKeyHandler -Bound | Where-Object Key -eq 'Enter'
  if ($enter.Function -eq 'AcceptLine') {
    Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {
      param($key, $arg)
      $line = ''
      $cursor = 0
      [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
      if ($line -ceq 'pin') {
        $location = Get-Location
        $path = if ($location.Provider.Name -eq 'FileSystem') { $location.ProviderPath } else { '' }
        $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($path))
        [Microsoft.PowerShell.PSConsoleReadLine]::Replace(0, $line.Length, '')
        [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine($key, $arg)
        [Console]::Write(([string][char]27) + ']627;orvane;' + $env:ORVANE_TERMINAL_PIN + ';' + $encoded + [char]7)
      } else {
        [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine($key, $arg)
      }
    }
  }
  try {
    if (!(Get-PSReadLineKeyHandler | Where-Object Key -eq 'Ctrl+Spacebar')) {
      Set-PSReadLineKeyHandler -Chord Ctrl+Spacebar -Function MenuComplete -ErrorAction Stop
    }
    if ($options.Parameters.ContainsKey('PredictionViewStyle')) {
      if ((Get-PSReadLineOption).PredictionSource -eq 'None') {
        Set-PSReadLineOption -PredictionSource History -ErrorAction Stop
      }
      Set-PSReadLineOption -PredictionViewStyle ListView -ErrorAction Stop
      $esc = [char]27
      Set-PSReadLineOption -Colors @{
        ListPredictionSelected = "$esc[38;2;34;55;68;48;2;220;232;239m"
      } -ErrorAction Stop
    }
  } catch {
    # Some consoles or PSReadLine versions do not support predictions.
  }
}
`;

function shellArgs(profile: TerminalProfile): TerminalProfile["args"] {
  if ((profile.id === "pwsh" || profile.id === "powershell") && Array.isArray(profile.args)) {
    const startup = Buffer.from(powerShellStartup, "utf16le").toString("base64");
    return [...profile.args, "-NoExit", "-EncodedCommand", startup];
  }
  return profile.args;
}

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

// ---- Profiles ----
// Probes run in the pty helper: starting a process blocks whoever starts it.
const run = async (file: string, args: string[], encoding: BufferEncoding = "utf8") =>
  (await runInHost(file, args, 4000))?.toString(encoding) ?? "";
const expand = (value: string) =>
  value.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? process.env[name.toUpperCase()] ?? whole);
const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
/** Windows Terminal settings are JSON with comments and trailing commas. */
function parseJsonc(text: string) {
  let out = "",
    quote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') quote = false;
    } else if (c === '"') {
      quote = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}
/** "C:\\x y\\a.exe" -b c  →  file and the rest of the command line. */
function splitCommandLine(commandline: string) {
  const line = expand(commandline.trim());
  const match = line.startsWith('"') ? /^"([^"]+)"\s*(.*)$/.exec(line) : /^(\S+)\s*(.*)$/.exec(line);
  return match ? { file: match[1]!, args: match[2] ?? "" } : null;
}
const kindOf = (file: string): TerminalProfile["kind"] => {
  const name = file.toLowerCase().replace(/^.*[\\/]/, "");
  if (name === "cmd.exe" || name === "cmd") return "cmd";
  if (name.startsWith("pwsh") || name.startsWith("powershell")) return "powershell";
  if (name === "wsl.exe" || name === "wsl") return "wsl";
  if (name.includes("bash") || name.includes("zsh") || name.endsWith("sh")) return "bash";
  return "other";
};

async function windowsProfiles() {
  const list: TerminalProfile[] = [];
  // The same shell found twice (e.g. detected and in Windows Terminal) is
  // listed once: paths compare case-insensitively, ignoring -NoLogo.
  const keyOf = (p: TerminalProfile) =>
    `${p.file.toLowerCase()} ${(Array.isArray(p.args) ? p.args.join(" ") : p.args).replace(/(^|\s)-nologo\b/gi, "")}`
      .replace(/\s+/g, " ")
      .trim();
  const add = (profile: TerminalProfile) => {
    if (!list.some((p) => keyOf(p) === keyOf(profile))) list.push(profile);
  };
  const system = process.env.SystemRoot || "C:\\Windows";
  const programFiles = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramW6432].filter(
    (p): p is string => !!p,
  );
  const localApp = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");

  // PowerShell 7 (newest first), from Program Files or the Store.
  const pwsh: string[] = [];
  for (const base of programFiles) {
    const dir = join(base, "PowerShell");
    try {
      for (const version of readdirSync(dir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })))
        if (isFile(join(dir, version, "pwsh.exe"))) pwsh.push(join(dir, version, "pwsh.exe"));
    } catch {
      // Not installed there.
    }
  }
  if (isFile(join(localApp, "Microsoft", "WindowsApps", "pwsh.exe")))
    pwsh.push(join(localApp, "Microsoft", "WindowsApps", "pwsh.exe"));
  if (pwsh[0])
    add({ id: "pwsh", name: "PowerShell", kind: "powershell", file: pwsh[0], args: ["-NoLogo"], source: "detected" });
  const powershell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (isFile(powershell))
    add({ id: "powershell", name: "Windows PowerShell", kind: "powershell", file: powershell, args: ["-NoLogo"], source: "detected" });
  const cmd = process.env.ComSpec || join(system, "System32", "cmd.exe");
  if (isFile(cmd)) add({ id: "cmd", name: "Command Prompt", kind: "cmd", file: cmd, args: [], source: "detected" });

  // Git Bash.
  for (const base of [...programFiles, join(localApp, "Programs")]) {
    const bash = join(base, "Git", "bin", "bash.exe");
    if (isFile(bash)) {
      add({ id: "git-bash", name: "Git Bash", kind: "bash", file: bash, args: ["--login", "-i"], source: "detected" });
      break;
    }
  }

  // WSL distributions (wsl.exe lists them in UTF-16).
  const wsl = join(system, "System32", "wsl.exe");
  if (isFile(wsl)) {
    const names = (await run(wsl, ["-l", "-q"], "utf16le"))
      .split(/\r?\n/)
      .map((n) => n.replace(/\0/g, "").trim())
      .filter((n) => n && !/\s/.test(n));
    for (const name of names)
      add({ id: `wsl:${name}`, name: `${name} (WSL)`, kind: "wsl", file: wsl, args: ["-d", name], source: "detected" });
  }

  // Visual Studio developer shells.
  const vswhere = join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (isFile(vswhere)) {
    try {
      const installs = JSON.parse((await run(vswhere, ["-all", "-prerelease", "-format", "json", "-utf8"])) || "[]") as {
        instanceId: string;
        installationPath: string;
        displayName?: string;
        catalog?: { productLineVersion?: string };
      }[];
      for (const vs of installs) {
        const label = vs.catalog?.productLineVersion ? `VS ${vs.catalog.productLineVersion}` : vs.displayName || "Visual Studio";
        const devShell = join(vs.installationPath, "Common7", "Tools", "Microsoft.VisualStudio.DevShell.dll");
        if (isFile(devShell) && isFile(powershell))
          add({
            id: `vs-ps:${vs.instanceId}`,
            name: `Developer PowerShell for ${label}`,
            kind: "powershell",
            file: powershell,
            args: ["-NoLogo", "-NoExit", "-Command", `&{Import-Module '${devShell}'; Enter-VsDevShell ${vs.instanceId} -SkipAutomaticLocation}`],
            source: "visual-studio",
          });
        const devCmd = join(vs.installationPath, "Common7", "Tools", "VsDevCmd.bat");
        if (isFile(devCmd) && isFile(cmd))
          add({
            id: `vs-cmd:${vs.instanceId}`,
            name: `Developer Command Prompt for ${label}`,
            kind: "cmd",
            file: cmd,
            args: `/k "${devCmd}"`,
            source: "visual-studio",
          });
      }
    } catch {
      // No usable answer from vswhere.
    }
  }

  // Custom profiles from Windows Terminal (store, preview or unpackaged).
  for (const settings of [
    join(localApp, "Packages", "Microsoft.WindowsTerminal_8wekyb3d8bbwe", "LocalState", "settings.json"),
    join(localApp, "Packages", "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe", "LocalState", "settings.json"),
    join(localApp, "Microsoft", "Windows Terminal", "settings.json"),
  ]) {
    if (!isFile(settings)) continue;
    try {
      const data = parseJsonc(readFileSync(settings, "utf8"));
      const profiles = Array.isArray(data?.profiles) ? data.profiles : data?.profiles?.list;
      for (const p of Array.isArray(profiles) ? profiles : []) {
        if (!p || p.hidden || typeof p.commandline !== "string" || typeof p.name !== "string") continue;
        const parts = splitCommandLine(p.commandline);
        if (!parts) continue;
        add({
          id: `wt:${typeof p.guid === "string" ? p.guid : p.name}`,
          name: p.name,
          kind: kindOf(parts.file),
          file: parts.file,
          args: parts.args,
          cwd: typeof p.startingDirectory === "string" ? expand(p.startingDirectory) : undefined,
          source: "windows-terminal",
        });
      }
    } catch {
      // Unreadable settings are skipped.
    }
  }
  return list;
}
function unixProfiles() {
  const list: TerminalProfile[] = [];
  const shells = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/usr/bin/fish", "/bin/sh"].filter(
    (s, i, all): s is string => !!s && all.indexOf(s) === i && existsSync(s),
  );
  for (const file of shells)
    list.push({ id: file, name: file.replace(/^.*\//, ""), kind: kindOf(file), file, args: ["-l"], source: "detected" });
  return list;
}
// The shells found last time (kept on disk across restarts) answer at once;
// a list older than 30 s is detected again in the background.
let cached: { at: number; profiles: TerminalProfile[] } | undefined;
let detecting: Promise<TerminalProfile[]> | undefined;
let savedProfiles: string | undefined;
function detect() {
  detecting ??= (async () => {
    const profiles = process.platform === "win32" ? await windowsProfiles() : unixProfiles();
    cached = { at: Date.now(), profiles };
    if (savedProfiles && profiles.length)
      writeFile(savedProfiles, JSON.stringify(profiles)).catch(() => {});
    return profiles;
  })().finally(() => {
    detecting = undefined;
  });
  return detecting;
}
export async function terminalProfiles() {
  if (!cached && savedProfiles) {
    const saved = await readFile(savedProfiles, "utf8").then((text) => JSON.parse(text), () => undefined);
    if (Array.isArray(saved) && saved.length && saved.every((p) => p && typeof p.id === "string" && typeof p.file === "string"))
      cached ??= { at: 0, profiles: saved };
  }
  if (!cached) return detect();
  if (Date.now() - cached.at > 30_000) void detect();
  return cached.profiles;
}

// ---- Sessions ----
interface Session {
  id: string;
  folder: string;
  profile: string;
  proc: Shell;
  /** `claude-login:<ticket>` for a Claude account sign-in; a pane may only
   * re-attach to a session that was opened for the same purpose. */
  purpose?: string;
  output: string;
  cursor: number;
  /** The shell's current folder, as its prompt last reported it. */
  cwd?: string;
  clients: Set<WebSocket>;
  inputClient?: WebSocket;
  idle?: ReturnType<typeof setTimeout>;
}
const sessions = new Map<string, Session>();
/** Terminals whose shell is starting in the pty host, by id. */
const starting = new Map<string, Promise<unknown>>();
const hostId = (session: Session) => createHash("sha256").update(session.id).digest("hex");

/** The laptop may attach to a shared desktop terminal. Terminal creation and
 * lifecycle remain with the desktop app, and no local protocol IDs leave it. */
export async function hostTerminals(allowed: (folder: string) => Promise<string | undefined>) {
  const visible = await Promise.all([...sessions.values()].map(async (session) =>
    !session.purpose?.startsWith(LOGIN_PREFIX) && await allowed(session.folder) ? {
      id: hostId(session), label: session.profile, folder: basename(session.folder) || "Shared folder",
    } : null));
  return visible.filter((session) => session !== null);
}

async function hostTerminal(id: string, allowed: (folder: string) => Promise<string | undefined>) {
  const session = [...sessions.values()].find((value) => hostId(value) === id);
  return session && !session.purpose?.startsWith(LOGIN_PREFIX) && await allowed(session.folder) && sessions.get(session.id) === session ? session : undefined;
}

export async function hostTerminalOutput(id: string, cursor: number, allowed: (folder: string) => Promise<string | undefined>) {
  const session = await hostTerminal(id, allowed);
  if (!session) return;
  if (!session.clients.size) {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => end(session), SESSION_IDLE_MS);
  }
  const first = session.cursor - session.output.length;
  const reset = cursor < first || cursor > session.cursor;
  return { cursor: session.cursor, reset, output: reset ? session.output : session.output.slice(cursor - first),
    cols: session.proc.cols, rows: session.proc.rows };
}

export async function writeHostTerminal(id: string, value: string, allowed: (folder: string) => Promise<string | undefined>) {
  const session = await hostTerminal(id, allowed);
  if (!session) return false;
  session.proc.write(value);
  return true;
}

const send = (ws: WebSocket, message: unknown) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
};
function end(session: Session) {
  clearTimeout(session.idle);
  sessions.delete(session.id);
  try {
    session.proc.kill();
  } catch {
    // Already gone.
  }
}
function release(session: Session, ws: WebSocket) {
  session.clients.delete(ws);
  if (session.inputClient === ws) session.inputClient = undefined;
  if (!session.clients.size) {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => end(session), SESSION_IDLE_MS);
  }
}
const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{6,64}$/.test(id);
const size = (n: unknown, max: number) => Math.max(2, Math.min(max, Math.floor(Number(n)) || 0));

// Strip command frames before storing scrollback. Reattaching to a shell
// must never repeat commands, and the marker belongs to just this shell.
function terminalOutput(pinToken: string, pin: (path: string) => void, cwd: (path: string) => void = () => {}) {
  const marker = `\x1b]627;orvane;${pinToken};`;
  const limit = 180_000; // UTF-8 and base64 can expand even a long Windows path.
  let pending = "";
  return (chunk: string) => {
    let data = pending + chunk;
    pending = "";
    let output = "";
    for (;;) {
      const start = data.indexOf(marker);
      if (start < 0) {
        const tail = data.lastIndexOf("\x1b");
        if (tail >= 0 && marker.startsWith(data.slice(tail))) {
          pending = data.slice(tail);
          data = data.slice(0, tail);
        }
        return output + data;
      }
      output += data.slice(0, start);
      const payload = start + marker.length;
      const end = data.indexOf("\x07", payload);
      if (end < 0) {
        if (data.length - payload <= limit) pending = data.slice(start);
        return output;
      }
      if (end - payload <= limit) {
        // "pin" sends the bare folder; the prompt sends "cwd:" + folder.
        const frame = /^(cwd:)?([A-Za-z0-9+/]*={0,2})$/.exec(data.slice(payload, end));
        if (frame) (frame[1] ? cwd : pin)(Buffer.from(frame[2]!, "base64").toString("utf8"));
      }
      data = data.slice(end + 1);
    }
  };
}

async function open(ws: WebSocket, message: Record<string, unknown>) {
  const id = message.id;
  if (!validId(id)) return;
  // A second open while the shell starts attaches to it once it has started.
  const pending = starting.get(id);
  if (pending) {
    await pending.catch(() => {});
    return open(ws, message);
  }
  const start = openSession(ws, id, message);
  starting.set(id, start);
  try {
    await start;
  } finally {
    if (starting.get(id) === start) starting.delete(id);
  }
}
async function openSession(ws: WebSocket, id: string, message: Record<string, unknown>) {
  const cols = size(message.cols, 1000),
    rows = size(message.rows, 500);
  const existing = sessions.get(id);
  const login = typeof message.profile === "string" && message.profile.startsWith(LOGIN_PREFIX) ? message.profile : undefined;
  if (existing && existing.purpose !== login)
    return send(ws, { t: "error", id, message: "This terminal belongs to another session." });
  if (existing) {
    clearTimeout(existing.idle);
    existing.clients.add(ws);
    try {
      existing.proc.resize(cols, rows);
    } catch {
      // Exited between messages.
    }
    return send(ws, { t: "attached", id, replay: existing.output, ...(existing.cwd ? { cwd: existing.cwd } : {}) });
  }
  if (login) return openLogin(ws, id, login, cols, rows);
  const profiles = await terminalProfiles();
  const profile = profiles.find((p) => p.id === message.profile) ?? profiles[0];
  if (!profile) return send(ws, { t: "error", id, message: "No shell was found on this computer." });
  let cwd = typeof message.cwd === "string" && message.cwd ? message.cwd : profile.cwd || homedir();
  try {
    if (!statSync(cwd).isDirectory()) cwd = homedir();
  } catch {
    cwd = homedir();
  }
  let proc: Shell;
  const pinToken = randomBytes(16).toString("hex");
  try {
    proc = await spawnShell(profile.file, shellArgs(profile), {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Orvane", ORVANE_TERMINAL_PIN: pinToken } as Record<string, string>,
    });
  } catch (error) {
    return send(ws, { t: "error", id, message: `Could not start ${profile.name}: ${error instanceof Error ? error.message : error}` });
  }
  const session: Session = { id, proc, folder: cwd, profile: profile.name, output: "", cursor: 0, clients: new Set([ws]) };
  sessions.set(id, session);
  // The pane may have gone while the shell started: keep it for a re-attach.
  if (ws.readyState !== ws.OPEN) release(session, ws);
  const readOutput = terminalOutput(pinToken, (path) => {
    if (session.inputClient) send(session.inputClient, { t: "pin", id, path });
  }, (path) => {
    if (!path || path === session.cwd) return;
    session.cwd = path;
    for (const client of session.clients) send(client, { t: "cwd", id, path });
  });
  proc.onData((chunk) => {
    const data = readOutput(chunk);
    if (!data) return;
    session.cursor += data.length;
    session.output += data;
    if (session.output.length > SCROLLBACK_CHARS * 1.2) session.output = session.output.slice(-SCROLLBACK_CHARS);
    for (const client of session.clients) send(client, { t: "o", id, d: data });
  });
  proc.onExit(({ exitCode }) => {
    if (sessions.get(id) !== session) return;
    clearTimeout(session.idle);
    sessions.delete(id);
    for (const client of session.clients) send(client, { t: "exit", id, code: exitCode });
  });
  send(ws, { t: "started", id, profile: profile.id, name: profile.name });
}
/** A Claude account sign-in: exactly the executable and arguments the agents
 * API prepared for that account (no shell, no renderer-supplied env). */
async function openLogin(ws: WebSocket, id: string, purpose: string, cols: number, rows: number) {
  const claim = claimLogin(purpose.slice(LOGIN_PREFIX.length));
  if (!claim) return send(ws, { t: "error", id, message: "This sign-in has ended. Start it again from Agent sessions → Settings." });
  const { launch } = claim;
  let proc: Shell;
  try {
    proc = await spawnShell(launch.file, launch.args, { name: "xterm-256color", cols, rows, cwd: launch.cwd, env: launch.env as Record<string, string> });
  } catch (error) {
    claim.ended(null);
    return send(ws, { t: "error", id, message: `Could not start Claude Code: ${error instanceof Error ? error.message : error}` });
  }
  const session: Session = { id, proc, purpose, folder: launch.cwd, profile: launch.name, cursor: 0, output: "", clients: new Set([ws]) };
  sessions.set(id, session);
  if (ws.readyState !== ws.OPEN) release(session, ws);
  claim.started(() => end(session));
  proc.onData((data) => {
    session.cursor += data.length;
    session.output += data;
    if (session.output.length > SCROLLBACK_CHARS * 1.2) session.output = session.output.slice(-SCROLLBACK_CHARS);
    for (const client of session.clients) send(client, { t: "o", id, d: data });
  });
  proc.onExit(({ exitCode }) => {
    claim.ended(exitCode);
    if (sessions.get(id) !== session) return;
    clearTimeout(session.idle);
    sessions.delete(id);
    for (const client of session.clients) send(client, { t: "exit", id, code: exitCode });
  });
  send(ws, { t: "started", id, profile: purpose, name: launch.name });
}
function handle(ws: WebSocket, raw: string) {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(raw);
  } catch {
    return;
  }
  const session = validId(message.id) ? sessions.get(message.id) : undefined;
  switch (message.t) {
    case "open":
      return void open(ws, message);
    case "in":
      if (session && typeof message.d === "string" && message.d.length <= MAX_INPUT) {
        if (session.clients.has(ws) && message.d.includes("\r")) session.inputClient = ws;
        session.proc.write(message.d);
      }
      return;
    case "resize":
      try {
        session?.proc.resize(size(message.cols, 1000), size(message.rows, 500));
      } catch {
        // Exited.
      }
      return;
    case "detach":
      if (session) release(session, ws);
      return;
    case "kill":
      if (session) end(session);
      return;
  }
}

function attach(http: Server | null | undefined) {
  if (!http) return;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * MAX_INPUT });
  http.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url || "").split("?")[0] !== PATH) return;
    if (!local(req)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => handle(ws, data.toString()));
      ws.on("close", () => {
        for (const session of sessions.values()) if (session.clients.has(ws)) release(session, ws);
      });
    });
  });
}
const profilesRoute = async (req: IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
  if ((req.url || "").split("?")[0] !== `${PATH}/profiles`) return next();
  const host = req.headers.host || "";
  if (
    !/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) ||
    (req.headers.origin && req.headers.origin !== `http://${host}`) ||
    req.headers["sec-fetch-site"] === "cross-site" ||
    !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")
  ) {
    res.statusCode = 403;
    return res.end();
  }
  const profiles = await terminalProfiles();
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  // The shell paths stay on the server; the page needs names and kinds.
  res.end(JSON.stringify({ profiles: profiles.map(({ id, name, kind, source }) => ({ id, name, kind, source })) }));
};
/** dataDirectory keeps the detected shell list across restarts. */
export function terminalApi(dataDirectory?: string): Plugin {
  return {
    name: "orvane-terminal",
    // Tests never write into the data folder.
    configResolved(config) {
      savedProfiles = dataDirectory && config.mode !== "test-storage" ? join(dataDirectory, "terminal-profiles.json") : undefined;
    },
    configureServer(server) {
      server.middlewares.use(profilesRoute);
      attach(server.httpServer as Server | null);
    },
    configurePreviewServer(server) {
      server.middlewares.use(profilesRoute);
      attach(server.httpServer as Server | null);
    },
  };
}
// Shells end with the server (Vite handles the signals and exits).
process.once("exit", () => {
  for (const session of sessions.values()) end(session);
});
