<script setup lang="ts">
// A new chat's project folder: the pinned projects as cards (Git workspaces
// and pinned folders), Alt+1-9 picks one, "Other folder" (Alt+O) opens the
// folder browser. UI Maker "Project folder picker" r1, Start cards.
import { computed, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import type { AgentSession } from "../exposition";
import { baseName, samePath } from "./files/explorer";
import { loadPinnedProjects, pinnedProjects, togglePin } from "../pinnedFolders";

const props = defineProps<{ folder: string; sessions: AgentSession[]; disabled?: boolean; browsing?: boolean }>();
const emit = defineEmits<{ pick: [path: string]; browse: [] }>();
const root = ref<HTMLElement>();

onMounted(() => void loadPinnedProjects(true));

const cards = computed(() =>
  pinnedProjects.value.slice(0, 9).map((project) => {
    const last = props.sessions
      .filter((session) => session.project && samePath(session.project, project.path))
      .reduce<AgentSession | undefined>((best, session) => (!best || session.updatedAt > best.updatedAt ? session : best), undefined);
    return { ...project, last };
  }),
);
const chosen = computed(() => props.folder.trim());
/** The folder in use is not a pinned one: the Other card shows it. */
const other = computed(() =>
  chosen.value && !cards.value.some((card) => samePath(card.path, chosen.value)) ? chosen.value : "",
);

const ago = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return hours < 48 ? "yesterday" : new Date(time).toLocaleDateString();
};

/** Alt+1-9 picks a pinned card; returns whether it did. */
function pickIndex(index: number) {
  const card = cards.value[index];
  if (!card || props.disabled) return false;
  emit("pick", card.path);
  return true;
}
function focus() {
  const buttons = root.value?.querySelectorAll<HTMLButtonElement>(".pc-card");
  const list = buttons ? [...buttons] : [];
  (list.find((button) => button.getAttribute("aria-pressed") === "true") ?? list[0])?.focus();
}
/** Arrow keys move between cards. */
function move(event: KeyboardEvent) {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const list = [...(root.value?.querySelectorAll<HTMLButtonElement>(".pc-card") ?? [])];
  const at = list.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  list[(at + (event.key === "ArrowRight" ? 1 : -1) + list.length) % list.length]?.focus();
}
defineExpose({ pickIndex, focus });
</script>

<template>
  <div ref="root" class="pc-cards" role="group" aria-label="Project folder" @keydown="move">
    <div
      v-for="(card, index) in cards"
      :key="card.path"
      class="pc-wrap"
    >
      <button
        type="button"
        class="pc-card"
        :aria-pressed="samePath(card.path, chosen)"
        :disabled="disabled"
        :title="card.path"
        @click="emit('pick', card.path)"
      >
        <span class="pc-top">
          <Icon :name="card.source === 'git' ? 'git' : 'pin'" :size="13" />
          <span class="pc-name">{{ card.name }}</span>
          <kbd>Alt {{ index + 1 }}</kbd>
        </span>
        <span class="pc-path">{{ card.path }}</span>
        <span class="pc-meta">{{ card.last ? `${card.last.title || "Untitled chat"} · ${ago(card.last.updatedAt)}` : "No chats yet" }}</span>
      </button>
      <button
        v-if="card.source === 'pin'"
        type="button"
        class="pc-unpin"
        :aria-label="`Unpin ${card.name}`"
        title="Unpin"
        @click="togglePin(card.path)"
      >
        <Icon name="close" :size="11" />
      </button>
    </div>
    <button
      type="button"
      class="pc-card pc-other"
      :class="{ 'pc-chosen': other }"
      :aria-pressed="!!other"
      :aria-expanded="browsing"
      :disabled="disabled"
      :title="other || 'Browse for a folder'"
      :aria-label="other ? `Other folder: ${baseName(other)}` : cards.length ? 'Other folder' : 'Choose a project folder'"
      @click="emit('browse')"
    >
      <span class="pc-top">
        <Icon name="folder-open" :size="13" />
        <span class="pc-name">{{ other ? baseName(other) : cards.length ? "Other folder…" : "Choose a project folder…" }}</span>
        <kbd>Alt O</kbd>
      </span>
      <span v-if="other" class="pc-path">{{ other }}</span>
      <span v-else-if="!cards.length" class="pc-meta">Pin folders from the browser to keep them here</span>
    </button>
  </div>
</template>

<style scoped>
.pc-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(176px, 1fr));
  gap: 6px;
  pointer-events: auto;
}
.pc-wrap {
  position: relative;
  min-width: 0;
}
.pc-card {
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 60px;
  padding: 7px 9px;
  border: 1px solid var(--cs-line2, #d5e0e5);
  border-radius: 9px;
  background: var(--pc-card, #fbfcfdeb);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.pc-card:hover:not(:disabled) {
  border-color: var(--pc-hover-border, #c9d7e0);
  background: var(--pc-card-hover, #fdfefe);
}
.pc-card:focus-visible {
  outline: none;
  border-color: #7b97a7;
  box-shadow: 0 0 0 3px #6f89981a;
}
.pc-card[aria-pressed="true"] {
  border-color: transparent;
  background: var(--pc-pressed, #e4edf2);
}
.pc-card:disabled {
  cursor: default;
  opacity: 0.6;
}
.pc-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.pc-top :deep(svg) {
  flex: none;
  color: #6f8998;
}
.pc-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--cs-strong, #273f50);
  font-size: 12.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pc-path,
.pc-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pc-path {
  color: var(--pc-faint, #8296a2);
  font: 10.5px/16px "Cascadia Code", Consolas, monospace;
}
.pc-meta {
  color: var(--cs-muted, #5d7381);
  font-size: 11px;
  line-height: 16px;
}
kbd {
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid #d6e0e6;
  border-bottom-width: 2px;
  border-radius: 4px;
  background: #fbfcfd;
  color: #5d7381;
  font: 10.5px/14px "Cascadia Code", Consolas, monospace;
  text-align: center;
}
.pc-other {
  border-style: dashed;
  background: transparent;
  justify-content: center;
}
.pc-other.pc-chosen {
  border-style: solid;
}
/* Unpin shows on the card's hover, beside its key. */
.pc-unpin {
  position: absolute;
  top: 6px;
  right: 54px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--cs-muted, #5d7381);
  opacity: 0;
  cursor: pointer;
}
.pc-wrap:hover .pc-unpin,
.pc-unpin:focus-visible {
  opacity: 1;
}
.pc-unpin:hover {
  background: var(--cs-hover, #dae6ed);
  color: var(--cs-strong, #273f50);
}
</style>
