import Dexie from "dexie";
import { parseWorkspace } from "./validation";
import { emptyWorkspace, type Workspace } from "./model";
export const LEGACY_STORAGE = "orvane.workspace.v1";
interface Snapshot {
  id?: number;
  data: Workspace;
  reason: string;
  at: number;
}
class RequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const clone = (value: Workspace): Workspace =>
  JSON.parse(JSON.stringify(value));

// Browser storage is read only for migration and recovery, never dual-written.
async function browserData(): Promise<{
  data?: Workspace;
  preferences: string[];
}> {
  const db = new Dexie("orvane");
  db.version(1).stores({
    workspace: "id",
    snapshots: "++id,at",
    preferences: "id",
  });
  try {
    // IndexedDB can be locked by another window on the same profile or be
    // unreadable; that only skips the legacy import, it must not stop loading.
    let previous: { data?: unknown } | undefined,
      preferences: string[] = [];
    try {
      previous = await db.table("workspace").get("current");
      preferences = (await db.table("preferences").toArray())
        .filter((p) => p.value)
        .map((p) => String(p.id));
    } catch (error) {
      console.warn("Legacy browser storage is unavailable.", error);
    }
    const raw = localStorage.getItem(LEGACY_STORAGE);
    const data = previous?.data ?? (raw ? JSON.parse(raw) : undefined);
    return {
      data: data === undefined ? undefined : parseWorkspace(data),
      preferences,
    };
  } finally {
    db.close();
  }
}

/** How often the editing window renews its lease (the server's lasts 15 s). */
export const LEASE_RENEW_MS = 4000;
export class WorkspaceStorage {
  writer = false;
  conflicted = false;
  private client = crypto.randomUUID();
  private revision = 0;
  private closed = false;
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private generation = 0;
  private baseline?: Workspace;
  private checkpointRemote?: Workspace;
  preserveRecoverySnapshot() {
    this.checkpointRemote = this.baseline;
  }
  private renewedAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closingData?: Workspace;
  private ordinary?: { data: Workspace; promise: Promise<void> };
  private owned?: () => Promise<void>;
  private preferences = new Set<string>();
  constructor(private changed: () => void | Promise<void>) {}
  private async request<T>(
    route: string,
    method = "GET",
    body?: object,
  ): Promise<T> {
    const json =
      body === undefined
        ? undefined
        : JSON.stringify({ ...body, client: this.client });
    const response = await fetch(`/__orvane/storage/${route}`, {
      method,
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      headers: json ? { "Content-Type": "application/json" } : undefined,
      body: json,
      // keepalive only while the window is hiding or closing. Chromium caps
      // all in-flight keepalive bodies at 64 KB together, so routine saves
      // using it fail with "Failed to fetch" whenever they overlap.
      keepalive:
        json !== undefined &&
        (this.closed || globalThis.document?.visibilityState === "hidden") &&
        json.length < 60_000 &&
        new TextEncoder().encode(json).length < 60_000,
    });
    let result;
    try {
      result = await response.json();
    } catch (error) {
      if (response.ok) throw error;
      throw new RequestError(
        503,
        "The local SQLite backend is unavailable. Start Orvane with pnpm dev or pnpm preview.",
      );
    }
    if (!response.ok)
      throw new RequestError(
        response.status,
        result.error || "The local database request failed.",
      );
    return result as T;
  }
  private resumed?: (remote?: Workspace, baseline?: Workspace) => Promise<void>;
  onResume(resumed: NonNullable<WorkspaceStorage["resumed"]>) {
    this.resumed = resumed;
  }
  private loseOwnership() {
    this.generation++;
    this.writer = false;
    this.conflicted = true;
    this.ordinary = undefined;
    this.closingData = undefined;
    void this.changed();
  }
  private async tick() {
    if (this.closed || this.ticking) return;
    if (this.writer && Date.now() - this.renewedAt < LEASE_RENEW_MS) return;
    this.ticking = true;
    let afterLease: (() => Promise<void> | void) | undefined;
    try {
      const lease = await this.request<{ owned: boolean; revision: number }>("lease", "POST", {});
      if (this.closed) {
        if (lease.owned) await this.request("release", "POST", {});
        return;
      }
      if (lease.owned) {
        this.renewedAt = Date.now();
        if (this.conflicted) {
          const baseline = this.baseline;
          const remote = lease.revision !== this.revision ? await this.read() : undefined;
          if (this.closed) return;
          this.conflicted = false;
          this.writer = true;
          afterLease = () => this.resumed?.(remote, baseline);
        } else if (!this.writer) {
          this.preferences = new Set((await this.request<{ keys: string[] }>("preferences")).keys);
          if (this.closed) return;
          this.writer = true;
          afterLease = this.owned;
        }
      } else if (this.writer) {
        this.loseOwnership();
      } else if (!this.conflicted && lease.revision !== this.revision) {
        await this.changed();
      }
    } finally {
      this.ticking = false;
    }
    // Initialization and recovery can save. Their HTTP requests must never
    // keep the heartbeat from running, including on the very first open.
    await afterLease?.();
  }
  async start(owned: () => Promise<void>) {
    this.owned = owned;
    this.timer ??= setInterval(() => void this.tick().catch(() => {}), 1000);
    await this.tick();
  }
  async read(adopt = true) {
    const result = await this.request<{ data: Workspace | null; revision: number }>("state");
    const data = result.data === null ? undefined : parseWorkspace(result.data);
    if (adopt) {
      this.revision = result.revision;
      this.baseline = data && clone(data);
    }
    return data;
  }
  async browserWorkspace() {
    return (await browserData()).data;
  }
  async initialize(): Promise<Workspace> {
    this.assertWriter();
    const current = await this.read();
    if (current) return current;
    const legacy = await browserData();
    const data = legacy.data || emptyWorkspace();
    await this.write(
      data,
      legacy.data ? "Before browser storage migration" : undefined,
    );
    for (const id of legacy.preferences) await this.learn(id);
    return data;
  }
  assertWriter() {
    if (!this.writer || this.conflicted || this.closed)
      throw Error(
        "This browser is read-only. Editing is active in another browser or tab.",
      );
  }
  async uploadThemeMedia(id: string, file: File) {
    this.assertWriter();
    const response = await fetch(`/__orvane/storage/theme-media/${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { "Content-Type": file.type, "X-Orvane-Editor": this.client },
      body: file,
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "Could not save the background file.");
    }
  }
  write(data: Workspace, reason?: string, snapshotBase?: Workspace) {
    this.assertWriter();
    this.closingData = reason ? undefined : data;
    if (!reason && !snapshotBase && this.ordinary) {
      this.ordinary.data = data;
      return this.ordinary.promise;
    }
    // Checkpoints must capture their exact input. Ordinary pending saves can
    // be superseded before any serialization/validation work is performed.
    const checkpoint =
      reason || snapshotBase ? parseWorkspace(clone(data)) : undefined;
    const base = snapshotBase ? parseWorkspace(clone(snapshotBase)) : undefined;
    const entry = { data, promise: undefined as unknown as Promise<void> };
    this.ordinary = !reason && !snapshotBase ? entry : undefined;
    const generation = this.generation;
    const operation = this.queue.then(async () => {
      if (this.ordinary === entry) this.ordinary = undefined;
      this.assertWriter();
      if (generation !== this.generation) throw Error("Editing changed before this save.");
      const json = checkpoint ? undefined : JSON.stringify(entry.data);
      const clean =
        checkpoint ?? parseWorkspace(JSON.parse(json!), json!.length);
      const receipt = crypto.randomUUID();
      const remote = this.checkpointRemote;
      let result: { revision: number };
      try {
        result = await this.request<{ revision: number }>(
          "state",
          "PUT",
          {
            data: clean,
            receipt,
            expectedRevision: this.revision,
            reason: remote ? "Before editing ownership recovery" : reason,
            snapshotBase: remote ?? base,
          },
        );
      } catch (error) {
        if (error instanceof RequestError) {
          if (generation === this.generation && [409, 423].includes(error.status))
            this.loseOwnership();
          throw error;
        }
        // Check the exact transaction before retrying an ambiguous failure.
        const saved = await this.request<{ receipt: string; revision: number } | null>("receipt");
        if (saved?.receipt !== receipt) throw error;
        result = saved;
      }
      if (generation !== this.generation) throw Error("Editing changed during this save.");
      this.revision = result.revision;
      this.baseline = clean;
      if (this.checkpointRemote === remote) this.checkpointRemote = undefined;
    });
    entry.promise = operation;
    this.queue = operation.catch(() => {});
    return operation;
  }
  async latestSnapshot() {
    return (await this.request<Snapshot | null>("snapshot")) || undefined;
  }
  async canvasRewind() {
    return this.request<import("./canvasRewind").RewindEntry[]>("canvas-rewind");
  }
  async learned(id: string) {
    return this.preferences.has(id);
  }
  async learn(id: string) {
    this.assertWriter();
    await this.request(`preference/${encodeURIComponent(id)}`, "POST", {});
    this.preferences.add(id);
  }
  private release() {
    let data: Workspace | undefined;
    if (!this.conflicted && !this.checkpointRemote && this.closingData) {
      try {
        const json = JSON.stringify(this.closingData);
        data = parseWorkspace(JSON.parse(json), json.length);
      } catch {
        // Invalid in-memory data must never replace the last valid commit.
      }
    }
    const payload = {
      client: this.client,
      data,
      expectedRevision: this.revision,
    };
    const body = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    });
    // Browsers cap keepalive payloads. Large workspaces still release their lease;
    // ordinary autosaving handles their data before a tab is closed.
    const release =
      body.size < 60_000
        ? body
        : new Blob([JSON.stringify({ client: this.client })], {
            type: "application/json",
          });
    if (!navigator.sendBeacon("/__orvane/storage/release", release))
      void this.request("release", "POST", {}).catch(() => {});
  }
  async close() {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed = true;
    if (this.writer) this.release();
    this.writer = false;
  }
}
