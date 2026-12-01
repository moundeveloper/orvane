import { randomUUID } from "node:crypto";
import { readdir, open, stat, realpath } from "node:fs/promises";
import { createReadStream, mkdirSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import Database from "better-sqlite3";
import {
  expositionSchema,
  expositionPartSchema,
  type AgentSession,
  type AgentMessage,
  type VisualRecord,
} from "../src/exposition.ts";
import { z } from "zod";
import { stepInput, stepOutput } from "./step-details.ts";
import { claudeContext, codexContext, type AgentContext } from "../src/agentSessions.ts";

const keySchema = z.string().min(1).max(1000);
const defaultPageSize = 60;
const readSchema = z.object({
  key: keySchema,
  before: z.string().max(300).optional(),
  limit: z.number().int().min(1).max(100).default(defaultPageSize),
});
export const visualTargetSchema = z.object({
  sessionId: z.string().min(1).max(200),
  projectPath: z.string().min(1).max(2000),
  /** The Claude config folder from the SessionStart binding, when the CLI
   * runs with CLAUDE_CONFIG_DIR (an added account). */
  configDir: z.string().min(1).max(2000).optional(),
});
export const visualShowSchema = visualTargetSchema.extend({
  anchorId: z.string().min(1).max(300).optional(),
  expectedRevision: z.number().int().nonnegative().default(0),
  view: expositionSchema,
});
export const visualUpdateSchema = visualTargetSchema.extend({
  id: z.string().min(1).max(200),
  expectedRevision: z.number().int().positive(),
  title: z.string().min(1).max(2000).optional(),
  summary: z.string().max(2000).optional(),
  parts: z.array(expositionPartSchema).min(1).max(12).optional(),
});
type Cache = {
  id: string;
  offset: number;
  size: number;
  mtime: number;
  ino: number;
  messages: AgentMessage[];
  ids: Set<string>;
  warnings: Set<string>;
  /** Context use after the newest reply that reported it. */
  context?: AgentContext;
  pending?: Promise<void>;
};
const canonical = (p: string) =>
  process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);

function codexUserMessage(record: any): string {
  if (record?.type !== "event_msg") return "";
  const event = record.payload;
  if (event?.type === "user_message")
    return typeof event.message === "string" ? event.message : "";
  const item = event?.item;
  if (
    event?.type !== "item_completed" ||
    item?.type !== "UserMessage" ||
    !Array.isArray(item.content)
  )
    return "";
  return item.content
    .filter(
      (part: { type?: string; text?: string }) =>
        part?.type === "text" && typeof part.text === "string",
    )
    .map((part: { text: string }) => part.text)
    .join("\n");
}
export class SessionTranscripts {
  private files = new Map<string, { path: string; info: AgentSession }>();
  private cache = new Map<string, Cache>();
  /** Codex subagent threads (size:mtime), skipped without rereading. */
  private subagents = new Map<string, string>();
  private indexedAt = 0;
  private indexing?: Promise<void>;
  private db: Database.Database;
  readonly root: string;
  constructor(
    directory: string,
    root = process.env.ORVANE_CLAUDE_PROJECTS_DIR ||
      join(
        process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
        "projects",
      ),
    database = "claude-visuals.sqlite",
    private readonly provider: "claude" | "codex" = "claude",
    /** Claude account this root belongs to. Default keeps the legacy
     * unprefixed keys (and their visuals); others are `claude@<id>:…`. */
    readonly profileId = "default",
  ) {
    this.root = resolve(root);
    mkdirSync(directory, { recursive: true });
    this.db = new Database(join(directory, database));
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS claude_visuals (session_key TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, anchor_id TEXT, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(session_key,id))",
    );
    // The session list from the last scan, so a restart only re-reads files
    // whose size or modification time changed.
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS transcript_index (scope TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL, stamp TEXT NOT NULL, info TEXT, PRIMARY KEY(scope,key))",
    );
    this.scope = `${provider}:${profileId}:${this.root}`;
    try {
      for (const row of this.db
        .prepare("SELECT key, path, stamp, info FROM transcript_index WHERE scope = ?")
        .all(this.scope) as { key: string; path: string; stamp: string; info: string | null }[]) {
        if (row.info) this.saved.set(row.key, { path: row.path, info: JSON.parse(row.info) });
        else this.subagents.set(row.key, row.stamp);
      }
    } catch {
      this.saved.clear();
      this.subagents.clear();
    }
  }
  private readonly scope: string;
  /** Entries loaded from transcript_index, used until the first scan ends. */
  private saved = new Map<string, { path: string; info: AgentSession }>();
  private saveIndex(next: Map<string, { path: string; info: AgentSession }>) {
    const rows = new Map<string, { path: string; stamp: string; info: string | null }>();
    for (const [key, { path, info }] of next)
      rows.set(key, { path, stamp: `${info.bytes}:${info.updatedAt}`, info: JSON.stringify(info) });
    for (const [key, stamp] of this.subagents)
      if (!rows.has(key)) rows.set(key, { path: "", stamp, info: null });
    const old = new Map(
      (this.db
        .prepare("SELECT key, stamp, info FROM transcript_index WHERE scope = ?")
        .all(this.scope) as { key: string; stamp: string; info: string | null }[])
        .map((row) => [row.key, row]),
    );
    const upsert = this.db.prepare(
      "INSERT INTO transcript_index (scope, key, path, stamp, info) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET path = excluded.path, stamp = excluded.stamp, info = excluded.info",
    );
    const remove = this.db.prepare("DELETE FROM transcript_index WHERE scope = ? AND key = ?");
    this.db.transaction(() => {
      for (const [key, row] of rows) {
        const before = old.get(key);
        if (before?.stamp !== row.stamp || before.info !== row.info)
          upsert.run(this.scope, key, row.path, row.stamp, row.info);
      }
      for (const key of old.keys()) if (!rows.has(key)) remove.run(this.scope, key);
    })();
  }
  private async allowed(path: string, resolvedRoot?: string) {
    const [root, target] = await Promise.all([
      resolvedRoot ?? realpath(this.root),
      realpath(path),
    ]);
    const rel = relative(root, target);
    if (rel.startsWith("..") || isAbsolute(rel))
      throw Error("Session path is outside the transcript directory.");
    return target;
  }
  private watcher?: FSWatcher;
  /** Something under the root changed since the last scan began. */
  private changed = true;
  /** Files the watcher named since the last scan. Windows also reports a
   * file being read (its access time), so each is checked before it counts. */
  private touched = new Set<string>();
  private async reallyChanged() {
    const names = [...this.touched];
    this.touched.clear();
    // Known files by lower-case relative name, with their size:mtime stamp.
    const known = new Map<string, string>();
    for (const { path, info } of this.files.values())
      known.set(relative(this.root, path).split(/[\\/]/).join("/").toLowerCase(),`${info.bytes}:${info.updatedAt}`);
    for (const [key, stamp] of this.subagents)
      known.set(Buffer.from(key.slice(key.lastIndexOf(":") + 1), "base64url").toString().toLowerCase(), stamp);
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const now = await stat(join(this.root, name)).catch(() => undefined);
      if ((now?.isFile() ? `${now.size}:${now.mtimeMs}` : undefined) !== known.get(name)) return true;
    }
    return false;
  }
  /** Rescan only after a change (at most every 3 s), and every minute in case
   * a change was missed. Without a watcher, every 3 s as before. */
  private watchRoot() {
    if (this.watcher) return;
    try {
      // The full path: watching a Windows 8.3 short path trips a libuv assertion.
      const watcher = watch(realpathSync.native(this.root), { recursive: true, persistent: false }, (_event, name) => {
        if (name) this.touched.add(String(name).split(/[\\/]/).join("/").toLowerCase());
        else this.changed = true;
      });
      watcher.on("error", () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
        this.changed = true;
      });
      this.watcher = watcher;
      this.changed = true;
    } catch {
      /* No folder yet, or watching is unavailable: rescan on a timer. */
    }
  }
  async list() {
    this.watchRoot();
    const age = Date.now() - this.indexedAt;
    if (age > 3000 && !this.changed && this.touched.size && (await this.reallyChanged())) this.changed = true;
    if (!this.indexedAt || age > 60_000 || (age > 3000 && (this.changed || !this.watcher))) {
      this.indexing ||= this.index().finally(() => {
        this.indexing = undefined;
      });
      await this.indexing;
    }
    return [...this.files.values()]
      .map((f) => f.info)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async find(key: string) {
    await this.list();
    const file = this.files.get(key);
    if (!file) throw Error("Session not found. Refresh the session list.");
    await this.allowed(file.path);
    return file.info;
  }
  /** The transcript file on disk, for a new session that continues this one. */
  async file(key: string) {
    await this.list();
    const file = this.files.get(key);
    if (!file) throw Error("Session not found. Refresh the session list.");
    return this.allowed(file.path);
  }
  invalidate() {
    this.indexedAt = 0;
  }
  private async *transcripts(
    path: string,
    depth: number,
  ): AsyncGenerator<string> {
    const entries = await readdir(path, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const file = join(path, entry.name);
      if (depth && entry.isDirectory())
        yield* this.transcripts(file, depth - 1);
      if (!depth && entry.isFile() && entry.name.endsWith(".jsonl")) yield file;
    }
  }
  private async index() {
    this.changed = false;
    const next = new Map<string, { path: string; info: AgentSession }>();
    let folders;
    try {
      folders = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.files.clear();
        this.indexedAt = Date.now();
        return;
      }
      throw error;
    }
    let rootReal: Promise<string> | undefined;
    const seen = new Set<string>();
    for (const folder of folders) {
      if (!folder.isDirectory() || folder.isSymbolicLink()) continue;
      const path = join(this.root, folder.name);
      for await (const file of this.transcripts(
        path,
        this.provider === "codex" ? 2 : 0,
      )) {
        const name = relative(this.root, file).split(/[\\/]/).join("/");
        const encoded = Buffer.from(name).toString("base64url");
        const key = this.provider === "codex"
          ? `codex:${encoded}`
          : this.profileId === "default" ? encoded : `claude@${this.profileId}:${encoded}`;
        try {
          // The root resolves once per scan; each file is still resolved.
          rootReal ??= realpath(this.root);
          await this.allowed(file, await rootReal);
          const info = await stat(file),
            existing = this.files.get(key) ?? this.saved.get(key),
            stamp = `${info.size}:${info.mtimeMs}`;
          seen.add(key);
          if (this.subagents.get(key) === stamp) continue;
          if (
            existing?.info.bytes === info.size &&
            existing.info.updatedAt === info.mtimeMs
          ) {
            next.set(key, existing);
            continue;
          }
          const handle = await open(file, "r");
          let head: string, tail: string;
          try {
            const length = Math.min(
                info.size,
                (this.provider === "codex" ? 384 : 96) * 1024,
              ),
              a = Buffer.alloc(length),
              b = Buffer.alloc(
                this.provider === "codex" ? 0 : Math.min(info.size, 32 * 1024),
              );
            await handle.read(a, 0, a.length, 0);
            await handle.read(
              b,
              0,
              b.length,
              Math.max(0, info.size - b.length),
            );
            head = a.toString("utf8");
            tail = b.toString("utf8");
          } finally {
            await handle.close();
          }
          let title = existing?.info.title || "",
            project = existing?.info.project || folder.name,
            sessionId = name.split("/").at(-1)!.slice(0, -6),
            subagent = false;
          for (const line of head.split("\n")) {
            try {
              const d = JSON.parse(line);
              if (this.provider === "codex") {
                if (d.type === "session_meta") {
                  if (typeof d.payload?.id === "string")
                    sessionId = d.payload.id;
                  if (typeof d.payload?.cwd === "string")
                    project = d.payload.cwd;
                  // A thread Codex spawned inside a session belongs to that
                  // session; listing it would show the session twice.
                  if (
                    d.payload?.thread_source === "subagent" ||
                    d.payload?.source?.subagent
                  )
                    subagent = true;
                }
                if (!title)
                  title = codexUserMessage(d)
                    .replace(/\s+/g, " ")
                    .slice(0, 140);
                continue;
              }
              if (typeof d.sessionId === "string") sessionId = d.sessionId;
              if (typeof d.cwd === "string") project = d.cwd;
              if (!title && d.type === "user") {
                const t = this.text(d.message?.content);
                if (t && !t.startsWith("<"))
                  title = t.replace(/\s+/g, " ").slice(0, 140);
              }
            } catch {}
          }
          if (subagent) {
            this.subagents.set(key, stamp);
            continue;
          }
          for (const line of this.provider === "claude"
            ? tail.split("\n")
            : []) {
            try {
              const d = JSON.parse(line);
              if (
                d.type === "custom-title" &&
                typeof d.customTitle === "string"
              )
                title = d.customTitle.slice(0, 140);
            } catch {}
          }
          next.set(key, {
            path: file,
            info: {
              key,
              ...(this.provider === "codex" ? { provider: this.provider } : { profileId: this.profileId }),
              sessionId,
              title:
                title ||
                (this.provider === "codex"
                  ? "Untitled Codex session"
                  : "Untitled session"),
              project,
              updatedAt: info.mtimeMs,
              bytes: info.size,
            },
          });
        } catch {
          /* A rotating/deleted/unreadable session does not hide the others. */
        }
      }
    }
    this.files = next;
    this.indexedAt = Date.now();
    for (const key of this.subagents.keys())
      if (!seen.has(key)) this.subagents.delete(key);
    this.saved.clear();
    try {
      this.saveIndex(next);
    } catch {
      /* The list still works; the next restart reads the files again. */
    }
    for (const key of this.cache.keys())
      if (!next.has(key)) this.cache.delete(key);
  }
  private text(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  private record(line: string, offset: number, cache: Cache) {
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      cache.warnings.add(
        "An incomplete or malformed transcript record was skipped.",
      );
      return;
    }
    if (this.provider === "codex") {
      const item = d?.payload;
      if (d?.type === "event_msg" && item?.type === "token_count") {
        const context = codexContext(item.info);
        if (context) cache.context = context;
        return;
      }
      const userMessage = codexUserMessage(d);
      if (userMessage) {
        d = {
          type: "user",
          message: { content: userMessage },
          timestamp: d.timestamp,
        };
      } else if (
        d?.type === "event_msg" && item?.type === "item_completed" &&
        typeof item.item?.id === "string" &&
        ["ImageView", "ContextCompaction", "Plan"].includes(item.item.type)
      ) {
        const entry = item.item;
        d = {
          type: "assistant",
          message: { content: [{
            type: "tool_use", id: entry.id, completed: true,
            name: entry.type === "ImageView" ? "Viewed image" : entry.type === "Plan" ? "Plan" : "Compacted context",
            input: entry.type === "ImageView" ? { file_path: entry.path } : undefined,
            output: entry.type === "Plan" ? entry.text : undefined,
          }] },
          timestamp: d.timestamp,
          uuid: `item:${entry.id}`,
        };
      } else if (
        d?.type === "response_item" &&
        item?.type === "message" &&
        item.role === "assistant"
      ) {
        const content = Array.isArray(item.content)
          ? item.content
              .filter((part: { type?: string }) => part?.type === "output_text")
              .map((part: { text?: string }) => ({
                type: "text",
                text: part.text,
              }))
          : [];
        d = {
          type: "assistant",
          message: { content },
          timestamp: d.timestamp,
          uuid: item.id,
        };
      } else if (
        d?.type === "response_item" &&
        ["function_call", "custom_tool_call", "local_shell_call"].includes(
          item?.type,
        ) &&
        typeof item.call_id === "string"
      ) {
        // Codex logs each tool call as its own item: read it like a Claude
        // tool_use, and its output like a tool_result.
        let input: unknown = item.input ?? item.action;
        if (typeof item.arguments === "string")
          try {
            input = JSON.parse(item.arguments);
          } catch {
            input = { arguments: item.arguments };
          }
        d = {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: item.call_id,
                name: String(item.name || item.type),
                input: typeof input === "string" ? { input } : input,
              },
            ],
          },
          timestamp: d.timestamp,
          uuid: `call:${item.call_id}`,
        };
      } else if (
        d?.type === "response_item" &&
        ["function_call_output", "custom_tool_call_output"].includes(
          item?.type,
        ) &&
        typeof item.call_id === "string"
      ) {
        let output = item.output;
        if (typeof output === "string")
          try {
            const parsed = JSON.parse(output);
            if (typeof parsed?.output === "string") output = parsed.output;
          } catch {
            /* Plain text output. */
          }
        d = {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: item.call_id,
                content: output,
              },
            ],
          },
          timestamp: d.timestamp,
        };
      } else return;
    }
    if (
      !d ||
      typeof d !== "object" ||
      !["user", "assistant"].includes(d.type) ||
      !d.message ||
      d.isSidechain
    )
      return;
    if (d.type === "assistant" && this.provider !== "codex") {
      const context = claudeContext(d.message.usage, d.message.model);
      if (context) cache.context = context;
    }
    const content = d.message.content,
      text = this.text(content),
      tools: AgentMessage["tools"] = [],
      at = typeof d.timestamp === "string" ? Date.parse(d.timestamp) : NaN;
    if (Array.isArray(content))
      for (const b of content) {
        if (
          b?.type === "tool_use" &&
          typeof b.id === "string" &&
          typeof b.name === "string"
        ) {
          const input = stepInput(b.input);
          tools.push({
            id: b.id,
            name: b.name,
            ...(b.completed === true ? { status: "completed" as const } : {}),
            ...(b.output ? { output: stepOutput(b.output) } : {}),
            ...(b.name.endsWith("exposition_show") &&
            typeof b.input?.view?.id === "string"
              ? { visualId: b.input.view.id }
              : {}),
            ...(input ? { input } : {}),
            ...(Number.isFinite(at) ? { startedAt: at } : {}),
          });
        }
        // A result lands in a later record: attach it to its call.
        if (b?.type === "tool_result" && typeof b.tool_use_id === "string")
          this.attachResult(cache, b, at);
      }
    if (!text && !tools.length) return;
    const id = typeof d.uuid === "string" ? d.uuid : `record-${offset}`;
    if (cache.ids.has(id)) return;
    cache.ids.add(id);
    // Tool calls logged one record at a time join the reply before them, so
    // a turn reads as one list of steps.
    const last = cache.messages.at(-1);
    if (!text && d.type === "assistant" && last?.role === "assistant") {
      last.tools.push(...tools.filter((tool) => !last.tools.some((item) => item.id === tool.id)));
      if (this.provider !== "codex") last.lastId = id;
      return;
    }
    cache.messages.push({
      id,
      role: d.type,
      text: text.slice(0, 30000),
      at: typeof d.timestamp === "string" ? d.timestamp : "",
      tools,
      truncated: text.length > 30000,
    });
    if (cache.messages.length > 2000) {
      const old = cache.messages.shift()!;
      cache.ids.delete(old.id);
      cache.warnings.add(
        "Showing the latest 2,000 transcript messages. The original file is unchanged.",
      );
    }
  }
  private attachResult(
    cache: { messages: AgentMessage[] },
    block: { tool_use_id: string; content?: unknown; is_error?: unknown },
    at: number,
  ) {
    for (let i = cache.messages.length - 1, seen = 0; i >= 0 && seen < 200; i--, seen++) {
      const tool = cache.messages[i]!.tools.find(
        (item) => item.id === block.tool_use_id,
      );
      if (!tool) continue;
      const output = stepOutput(block.content);
      tool.status = block.is_error === true ? "failed" : "completed";
      if (output) tool.output = output;
      if (Number.isFinite(at)) tool.endedAt = at;
      return;
    }
  }
  private async refresh(key: string) {
    await this.list();
    const file = this.files.get(key);
    if (!file) throw Error("Session not found. Refresh the session list.");
    const path = await this.allowed(file.path),
      info = await stat(path);
    let c = this.cache.get(key);
    if (
      !c ||
      info.ino !== c.ino ||
      info.size < c.offset ||
      (info.size === c.size && info.mtimeMs !== c.mtime)
    ) {
      c = {
        id: randomUUID(),
        offset: 0,
        size: 0,
        mtime: 0,
        ino: info.ino,
        messages: [],
        ids: new Set(),
        warnings: new Set(),
      };
      this.cache.set(key, c);
    }
    if (c.pending) {
      await c.pending;
      return c;
    }
    const cache = c;
    // Bounded read caches; selecting many sessions must not retain every chat.
    this.cache.delete(key);
    this.cache.set(key, cache);
    if (this.cache.size > 8)
      for (const [older, entry] of this.cache) {
        if (older !== key && !entry.pending) {
          this.cache.delete(older);
          break;
        }
      }
    cache.pending = (async () => {
      // A record split across chunks is kept as a list of pieces and joined
      // once at its newline; joining on every chunk copied long records
      // over and over.
      let pending: Buffer[] = [],
        pendingLength = 0,
        dropping = false,
        position = cache.offset;
      // Read a snapshot, and only commit complete newline-terminated records.
      if (info.size > cache.offset)
        for await (const raw of createReadStream(path, {
          start: cache.offset,
          end: info.size - 1,
          highWaterMark: 1024 * 1024,
        })) {
          const chunk = raw as Buffer;
          let from = 0;
          for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, from)) {
            const segment = chunk.subarray(from, i);
            if (!dropping) {
              if (pendingLength + segment.length <= 1_048_576)
                this.record(
                  (pendingLength
                    ? Buffer.concat([...pending, segment])
                    : segment
                  ).toString("utf8"),
                  position,
                  cache,
                );
              else
                cache.warnings.add(
                  "Oversized transcript records were skipped; tool output and embedded images are not imported.",
                );
            }
            position += pendingLength + segment.length + 1;
            pending = [];
            pendingLength = 0;
            dropping = false;
            from = i + 1;
            cache.offset = position;
          }
          const rest = chunk.subarray(from);
          if (!dropping && pendingLength + rest.length <= 1_048_576) {
            if (rest.length) pending.push(rest);
            pendingLength += rest.length;
          } else {
            position += pendingLength + rest.length;
            pending = [];
            pendingLength = 0;
            dropping = true;
            cache.warnings.add(
              "Oversized transcript records were skipped; tool output and embedded images are not imported.",
            );
          }
        }
      cache.size = info.size;
      cache.mtime = info.mtimeMs;
    })().finally(() => {
      cache.pending = undefined;
    });
    await cache.pending;
    return cache;
  }
  async read(args: unknown) {
    const { key, before, limit } = readSchema.parse(args),
      cache = await this.refresh(key);
    return this.page(key, cache, limit, before);
  }

  async readLatest(key: string, since: string) {
    const cache = await this.refresh(key);
    // Every visual insert or update increments this sum, including writes
    // made by another process using the same workspace database.
    const { total } = this.db.prepare(
      "SELECT COALESCE(SUM(revision), 0) AS total FROM claude_visuals WHERE session_key = ?",
    ).get(key) as { total: number };
    const revision = [cache.id, cache.size, cache.mtime, this.files.get(key)!.info.updatedAt, total].join("/");
    if (since === revision) return { unchanged: true as const };
    return { ...this.page(key, cache, defaultPageSize), revision };
  }

  private page(key: string, cache: Cache, limit: number, before?: string) {
    const end = before
      ? cache.messages.findIndex((m) => m.id === before)
      : cache.messages.length;
    if (end < 0)
      throw Error("Older messages are no longer cached. Reopen the session.");
    const start = Math.max(0, end - limit);
    return {
      session: this.files.get(key)!.info,
      messages: cache.messages.slice(start, end),
      before: start ? cache.messages[start]!.id : null,
      warnings: [...cache.warnings],
      visuals: this.visuals(key),
      context: cache.context ?? null,
    };
  }
  visuals(key: string): VisualRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM claude_visuals WHERE session_key = ? ORDER BY updated_at",
        )
        .all(key) as {
        session_key: string;
        data: string;
        anchor_id: string | null;
        revision: number;
        updated_at: number;
      }[]
    ).map((r) => ({
      view: expositionSchema.parse(JSON.parse(r.data)),
      sessionKey: r.session_key,
      anchorId: r.anchor_id,
      revision: r.revision,
      updatedAt: r.updated_at,
    }));
  }
  private async target(args: z.infer<typeof visualTargetSchema>) {
    const matches = (await this.list()).filter(
      (s) =>
        s.sessionId === args.sessionId &&
        canonical(s.project) === canonical(args.projectPath),
    );
    if (matches.length !== 1)
      throw Error(
        "Provide the exact Claude session ID and project path from the Orvane session context. Never guess the most recent session.",
      );
    return matches[0]!;
  }
  async show(raw: unknown) {
    const args = visualShowSchema.parse(raw),
      session = await this.target(args),
      cache = await this.refresh(session.key);
    if (
      args.anchorId &&
      !cache.ids.has(args.anchorId) &&
      !cache.messages.some((m) => m.tools.some((t) => t.id === args.anchorId))
    )
      throw Error(
        "Anchor does not belong to the selected session’s cached messages.",
      );
    return this.write(
      session.key,
      args.view,
      args.expectedRevision,
      args.anchorId,
    );
  }
  async update(raw: unknown) {
    const args = visualUpdateSchema.parse(raw),
      session = await this.target(args),
      old = this.visuals(session.key).find((v) => v.view.id === args.id);
    if (!old) throw Error("Explanation not found in this session.");
    const view = expositionSchema.parse({
      ...old.view,
      ...(args.title ? { title: args.title } : {}),
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      parts: args.parts
        ? old.view.parts
            .map((p) => args.parts!.find((n) => n.id === p.id) || p)
            .concat(
              args.parts.filter(
                (p) => !old.view.parts.some((o) => o.id === p.id),
              ),
            )
        : old.view.parts,
    });
    return this.write(
      session.key,
      view,
      args.expectedRevision,
      old.anchorId || undefined,
    );
  }
  private write(
    sessionKey: string,
    view: z.infer<typeof expositionSchema>,
    expected: number,
    anchorId?: string,
  ) {
    if (Buffer.byteLength(JSON.stringify(view)) > 100_000)
      throw Error("Keep an explanation below 100 KB.");
    return this.db
      .transaction(() => {
        const old = this.db
          .prepare(
            "SELECT revision,anchor_id FROM claude_visuals WHERE session_key=? AND id=?",
          )
          .get(sessionKey, view.id) as
          { revision: number; anchor_id: string | null } | undefined;
        if ((old?.revision || 0) !== expected)
          throw Error(
            `Explanation changed. Current revision: ${old?.revision || 0}. Read it before updating.`,
          );
        const revision = expected + 1,
          updatedAt = Date.now(),
          anchor = anchorId || old?.anchor_id || null;
        this.db
          .prepare(
            "INSERT INTO claude_visuals VALUES (?,?,?,?,?,?) ON CONFLICT(session_key,id) DO UPDATE SET data=excluded.data,anchor_id=excluded.anchor_id,revision=excluded.revision,updated_at=excluded.updated_at",
          )
          .run(
            sessionKey,
            view.id,
            JSON.stringify(view),
            anchor,
            revision,
            updatedAt,
          );
        return { id: view.id, sessionKey, revision, updatedAt };
      })
      .immediate();
  }
  close() {
    this.watcher?.close();
    this.watcher = undefined;
    this.db.close();
  }
}
