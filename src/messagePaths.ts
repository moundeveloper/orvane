import { api } from "./components/files/explorer";

type Listener = (directory: boolean | null) => void;
// Share only pending work. A newly opened message checks the filesystem again.
const listeners = new Map<string, Listener[]>();
const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

export function checkMessagePath(path: string, receive: Listener) {
  // A malformed Markdown destination must not invalidate other messages' batch.
  if (path.includes("\0") || !/^(?:[a-z]:[\\/]|[\\/])/i.test(path)) {
    queueMicrotask(() => receive(null));
    return;
  }
  const waiting = listeners.get(path);
  if (waiting) {
    waiting.push(receive);
    return;
  }
  listeners.set(path, [receive]);
  queued.add(path);
  timer ??= setTimeout(() => {
    timer = undefined;
    const paths = [...queued];
    queued.clear();
    // The file API returns at most 200 entries per request.
    for (let i = 0; i < paths.length; i += 200) void resolveBatch(paths.slice(i, i + 200));
  }, 60);
}

async function resolveBatch(paths: string[]) {
  type Entry = { dir: boolean | null };
  let entries: Entry[] = [];
  try {
    ({ entries } = await api<{ entries: Entry[] }>("exists", { paths }));
  } catch {
    // Unavailable files stay plain text.
  }
  paths.forEach((path, index) => {
    const waiting = listeners.get(path)!;
    listeners.delete(path);
    for (const receive of waiting) receive(entries[index]?.dir ?? null);
  });
}
