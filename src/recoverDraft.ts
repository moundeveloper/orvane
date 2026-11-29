import type { Workspace } from "./model";
import { parseWorkspace } from "./validation";

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const identified = (items: unknown[]): items is { id: string }[] =>
  items.every((item) => record(item) && typeof item.id === "string") &&
  new Set(items.map((item) => (item as { id: string }).id)).size ===
    items.length;

// Replay local edits over the newer SQLite workspace. For overlapping edits
// the visible draft wins. SQLite checkpoints the entire other version on save.
function replay(base: unknown, local: unknown, remote: unknown): unknown {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(remote, local)) return local;
  if (record(base) && record(local) && record(remote)) {
    return Object.fromEntries(
      [...new Set([...Object.keys(local), ...Object.keys(remote)])]
        .map(
          (key) => [key, replay(base[key], local[key], remote[key])] as const,
        )
        .filter(([, value]) => value !== undefined),
    );
  }
  if (
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(remote) &&
    identified(base) &&
    identified(local) &&
    identified(remote)
  ) {
    const index = (items: { id: string }[]) =>
      new Map(items.map((item) => [item.id, item]));
    const before = index(base),
      mine = index(local),
      theirs = index(remote);
    const order = equal([...before.keys()], [...mine.keys()])
      ? [...theirs.keys(), ...mine.keys()]
      : [...mine.keys(), ...theirs.keys()];
    return [...new Set(order)]
      .map((id) => replay(before.get(id), mine.get(id), theirs.get(id)))
      .filter((item) => item !== undefined);
  }
  return local;
}

export function recoverDraft(
  base: Workspace | undefined,
  local: Workspace,
  remote: Workspace,
): Workspace {
  try {
    return parseWorkspace(replay(base, local, remote));
  } catch {
    // Separate, valid edits can violate a cross-field constraint when combined.
    return parseWorkspace(local);
  }
}
