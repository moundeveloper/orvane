// Pinned projects for a new agent chat: the Git workspaces saved in the Git
// app plus the folders pinned from the project folder browser. The pin list
// lives in the workspace database, so every Agent sessions app, the AI
// launcher and backups share it.
import { computed, reactive } from "vue";
import { agentRequest } from "./exposition";
import { gitRequest, type GitWorkspace } from "./git";
import { baseName, samePath } from "./components/files/explorer";

export interface PinnedProject {
  name: string;
  path: string;
  /** git: saved in the Git app (managed there); pin: pinned here. */
  source: "git" | "pin";
}

const state = reactive({
  pins: [] as string[],
  git: [] as GitWorkspace[],
  loaded: false,
});
let loading: Promise<void> | null = null;

export function loadPinnedProjects(force = false) {
  if (loading && !force) return loading;
  loading = Promise.all([
    agentRequest<{ folders: string[] }>("pinned-folders")
      .then(({ folders }) => (state.pins = folders))
      .catch(() => undefined),
    gitRequest<GitWorkspace[]>("git_workspace_list")
      .then((list) => (state.git = list))
      .catch(() => undefined),
  ]).then(() => {
    state.loaded = true;
  });
  return loading;
}

export const pinnedProjects = computed<PinnedProject[]>(() => {
  const list: PinnedProject[] = state.git.map((item) => ({ name: item.name, path: item.path, source: "git" }));
  for (const path of state.pins)
    if (!list.some((item) => samePath(item.path, path))) list.push({ name: baseName(path), path, source: "pin" });
  return list;
});

export function isPinned(path: string) {
  return pinnedProjects.value.some((item) => samePath(item.path, path));
}

/** Pins or unpins a folder. Git workspaces stay: they are managed in the Git app. */
export async function togglePin(path: string) {
  const pinned = state.pins.some((item) => samePath(item, path));
  if (!pinned && isPinned(path)) return;
  const next = pinned ? state.pins.filter((item) => !samePath(item, path)) : [...state.pins, path];
  const previous = state.pins;
  state.pins = next;
  try {
    state.pins = (await agentRequest<{ folders: string[] }>("pinned-folders", { folders: next })).folders;
  } catch {
    state.pins = previous;
  }
}
