<script setup lang="ts">
import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { agentNames, type AgentProvider, type AgentRun } from "../agentSessions";
import { agentRequest } from "../exposition";
import type { CanvasApp } from "../model";
import { harness } from "../agentHarness";
import CustomSelect from "./CustomSelect.vue";
import Icon from "./Icon.vue";
import SessionChat from "./SessionChat.vue";
import type { AgentDraft } from "../agentNavigation";
import SessionList from "./SessionList.vue";
import type { AgentSession } from "../exposition";

const props = defineProps<{
  apps: CanvasApp[];
  anchor?: HTMLElement;
  popovers?: HTMLElement;
}>();
const emit = defineEmits<{
  close: [];
  /** Dock this session's chat on the right side of the window. */
  pin: [key: string];
  "pin-draft": [draft: AgentDraft];
  /** Open this session in an Agent sessions app. */
  open: [key: string];
  /** A task started here: Agent sessions follows its live run. */
  started: [run: AgentRun];
}>();
/** New task starts a session; Sessions picks one and chats with it here. */
const mode = ref<"new" | "sessions">("new");
/** The highlighted session; its chat shows under the list. */
const chosen = ref<AgentSession | null>(null);
const sessionCount = ref(0);
const list = ref<{ key(event: KeyboardEvent): void; focusRows(): void }>();
/** The session list folded away (remembered), so the chat gets the room. */
const LIST_KEY = "orvane.agent-launcher.list-collapsed";
const listCollapsed = ref((() => {
  try {
    return localStorage.getItem(LIST_KEY) === "1";
  } catch {
    return false;
  }
})());
watch(listCollapsed, (value) => {
  try {
    localStorage.setItem(LIST_KEY, value ? "1" : "0");
  } catch {
    /* only a convenience */
  }
});
const searchField = () => panel.value?.querySelector<HTMLInputElement>(".session-search input");
const chat = ref<{ focus(): void }>();
/** Agent sessions loads on demand: focus its composer once it is there
 * (unless the user has moved on: another tab, or typing in another field). */
let focusWatch: MutationObserver | undefined;
/** The dock's height (folder card, pictures, composer): the New task box
 * follows it as the draft grows. */
const composeHeight = ref(190);
let composeWatch: MutationObserver | undefined;
let composeSize: ResizeObserver | undefined;
let measured: Element | null = null;
function watchCompose() {
  const root = panel.value;
  if (!root || composeWatch) return;
  const follow = () => {
    const compose = root.querySelector(".launcher-new .cs-compose");
    if (compose === measured) return;
    composeSize?.disconnect();
    measured = compose;
    if (!compose) return;
    composeSize = new ResizeObserver(() => {
      const height = (compose as HTMLElement).offsetHeight;
      if (height) composeHeight.value = height;
    });
    composeSize.observe(compose);
  };
  composeWatch = new MutationObserver(follow);
  composeWatch.observe(root, { childList: true, subtree: true });
  follow();
}
function focusNew() {
  focusWatch?.disconnect();
  const root = panel.value;
  if (!root) return;
  const attempt = () => {
    if (mode.value !== "new") return true;
    const field = root.querySelector<HTMLTextAreaElement>('.launcher-new textarea[aria-label="Message"]');
    if (!field) return false;
    const active = document.activeElement;
    const typingElsewhere = active instanceof HTMLElement && !root.contains(active)
      && (active.isContentEditable || active.matches("input, textarea, select, iframe, webview"));
    if (!typingElsewhere) field.focus({ preventScroll: true });
    return true;
  };
  if (attempt()) return;
  focusWatch = new MutationObserver(() => {
    if (attempt()) focusWatch?.disconnect();
  });
  focusWatch.observe(root, { childList: true, subtree: true });
}
watch(mode, async (value) => {
  await nextTick();
  if (value === "sessions") searchField()?.focus({ preventScroll: true });
  if (value === "new") focusNew();
});
/** Enter or a click: go to the session's composer. */
async function openChosen(session: AgentSession) {
  chosen.value = session;
  await nextTick();
  chat.value?.focus();
}
/** ↑ ↓ Enter reach the list from anywhere in the launcher but a text field. */
function sessionsKey(event: KeyboardEvent) {
  if (mode.value !== "sessions" || event.defaultPrevented) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("textarea, input, button:not(.session-row)")) return;
  if (target?.closest(".session-list")) return;
  list.value?.key(event);
}
/** Ctrl+Shift+J pins the draft (New task) or the chat shown (Sessions). */
function pinChosen() {
  if (mode.value === "new") {
    const value = latest.value ?? newDraft.value;
    if (!value) return false;
    emit("pin-draft", value);
    latest.value = { ...value, text: "" };
    return true;
  }
  if (mode.value !== "sessions" || !chosen.value) return false;
  emit("pin", chosen.value.key);
  return true;
}
defineExpose({ pinChosen });
/** Esc in the chat's composer returns to the list. */
function leaveChat() {
  if (listCollapsed.value) searchField()?.focus({ preventScroll: true });
  else list.value?.focusRows();
}
const preferencesKey = "orvane.agent-launcher.v1";
type Preferences = {
  provider?: AgentProvider;
  models?: Partial<Record<AgentProvider, string>>;
  draft?: string;
};
function preferences(): Preferences {
  try {
    return JSON.parse(localStorage.getItem(preferencesKey) ?? "{}") || {};
  } catch {
    return {};
  }
}
const saved = preferences();
const provider = ref<AgentProvider>(
  saved.provider === "claude" ? "claude" : "codex",
);
const models = ref(saved.models ?? {});
const surveying = ref("");
const error = ref("");
const panel = ref<HTMLElement>();
/** The draft handed to the composer (on open and on a provider switch);
 * `latest` follows what the composer holds now. */
const newDraft = ref<AgentDraft | null>(null);
const latest = ref<AgentDraft | null>(null);
const previous =
  document.activeElement instanceof HTMLElement ? document.activeElement : null;
let restoreFocus = false;
const providerOptions = Object.entries(agentNames).map(([value, label]) => ({
  value,
  label,
}));
function draftFor(kind: AgentProvider, text: string, folder: string, paths: string[] = []): AgentDraft {
  return {
    provider: kind,
    folder,
    text,
    paths,
    model: models.value[kind] ?? "",
    // The default edit mode from Agent sessions → Settings.
    mode: harness.settings.defaultModes?.[kind] ?? "",
    effort: "",
  };
}
/** Another provider keeps the text, folder and attachments. */
function chooseProvider(value: string) {
  const kind: AgentProvider = value === "claude" ? "claude" : "codex";
  if (kind === provider.value) return;
  const now = latest.value ?? newDraft.value;
  provider.value = kind;
  newDraft.value = draftFor(kind, now?.text ?? "", now?.folder || surveying.value, now?.paths ?? []);
  latest.value = null;
  void nextTick(focusNew);
}
/** Sent: as soon as the draft's run starts, Agent sessions takes it over and
 * shows it working (steps, the DNA loader). The session key comes later,
 * once the CLI has written the session; it is the fallback. */
let handedOver = false;
async function handOver(runId: string) {
  if (handedOver) return;
  handedOver = true;
  if (latest.value) latest.value = { ...latest.value, text: "", runId: undefined };
  const run = await agentRequest<AgentRun | null>("inspect-run", { id: runId }).catch(() => null);
  if (run) emit("started", run);
  else handedOver = false;
}
function trackDraft(value: AgentDraft) {
  latest.value = value;
  if (value.model !== undefined) models.value[value.provider] = value.model;
  if (value.runId && mode.value === "new") void handOver(value.runId);
}
function started(key: string) {
  if (mode.value !== "new" || handedOver) return;
  handedOver = true;
  if (latest.value) latest.value = { ...latest.value, text: "" };
  emit("open", key);
}
function showError(cause: unknown) {
  error.value =
    cause instanceof Error ? cause.message : "Could not prepare the task.";
}
function storePreferences() {
  const now = latest.value ?? newDraft.value;
  localStorage.setItem(
    preferencesKey,
    JSON.stringify({
      provider: provider.value,
      models: models.value,
      draft: now ? now.text : saved.draft ?? "",
    }),
  );
}
function close() {
  restoreFocus = true;
  emit("close");
}
function dismiss() {
  emit("close");
}
function dismissOnFrameFocus() {
  if (document.activeElement instanceof HTMLIFrameElement) dismiss();
}
function outside(event: PointerEvent) {
  if (event.button !== 0) return;
  const path = event.composedPath();
  if (
    [panel.value, props.popovers, props.anchor].some(
      (element) => element && path.includes(element),
    )
  )
    return;
  // The composer's menus (model, effort, account) and picture peek are
  // teleported to the body: they still belong to the launcher.
  if (path.some((node) => node instanceof Element && node.matches(".select-popover, .image-peek")))
    return;
  dismiss();
}
onMounted(async () => {
  watchCompose();
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("orvane:guest-pointer-down", dismiss);
  window.addEventListener("blur", dismissOnFrameFocus);
  try {
    surveying.value = (
      await agentRequest<{ surveying: string }>("launcher")
    ).surveying;
    newDraft.value = draftFor(provider.value, saved.draft ?? "", surveying.value);
    await nextTick();
    focusNew();
  } catch (cause) {
    showError(cause);
  }
});
onBeforeUnmount(() => {
  focusWatch?.disconnect();
  composeWatch?.disconnect();
  composeSize?.disconnect();
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("orvane:guest-pointer-down", dismiss);
  window.removeEventListener("blur", dismissOnFrameFocus);
  storePreferences();
  if (restoreFocus && previous?.isConnected)
    previous.focus({ preventScroll: true });
});
</script>

<template>
  <section
    ref="panel"
    id="agent-launcher"
    class="agent-launcher floating-panel workspace-frost"
    role="dialog"
    tabindex="-1"
    aria-label="AI launcher"
    @keydown.esc.stop.prevent="close"
  >
    <header>
      <Icon name="ai" :size="16" />
      <div class="launcher-tabs" role="tablist" aria-label="AI launcher">
        <button type="button" role="tab" :aria-selected="mode === 'new'" @click="mode = 'new'">New task</button>
        <button type="button" role="tab" :aria-selected="mode === 'sessions'" @click="mode = 'sessions'">Sessions{{ sessionCount ? ` · ${sessionCount}` : "" }}</button>
      </div>
      <span class="launcher-space"></span>
      <template v-if="mode === 'new'">
        <CustomSelect
          class="launcher-provider"
          :model-value="provider"
          aria-label="Provider"
          :options="providerOptions"
          trigger-icon="bot"
          :teleport-to="popovers"
          @update:model-value="chooseProvider"
        />
        <button type="button" class="launcher-icon" aria-label="Pin new session"
          data-tip="Pin new session · Ctrl+Shift+J" :disabled="!newDraft" @click="pinChosen()">
          <Icon name="pin" :size="15" />
        </button>
      </template>
      <template v-if="mode === 'sessions'">
        <button type="button" class="launcher-icon" aria-label="Pin to side" data-tip="Pin to side · Ctrl+Shift+J" :disabled="!chosen" @click="chosen && emit('pin', chosen.key)">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 2.5 13.5 6l-2.5 1-2.5 3 .5 2.5L4 7.5 6.5 8l3-2.5z" /><path d="M5.5 10.5 2.5 13.5" /></svg>
        </button>
        <button type="button" class="launcher-icon" aria-label="Open in Agent sessions" data-tip="Open in Agent sessions" :disabled="!chosen" @click="chosen && emit('open', chosen.key)">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7.5 8.5M12 9.5V13H3V4h3.5" /></svg>
        </button>
      </template>
      <button
        type="button"
        aria-label="Close AI launcher"
        @click="close"
      >
        <Icon name="close" :size="15" />
      </button>
    </header>
    <div v-show="mode === 'sessions'" class="launcher-sessions" @keydown="sessionsKey">
      <SessionList
        ref="list"
        class="launcher-list"
        :collapsed="listCollapsed"
        @select="chosen = $event"
        @pick="openChosen"
        @count="sessionCount = $event"
        @expand="listCollapsed = false"
      >
        <template #actions>
          <button
            type="button"
            class="launcher-icon launcher-fold"
            :class="{ folded: listCollapsed }"
            :aria-expanded="!listCollapsed"
            :aria-label="listCollapsed ? 'Show sessions' : 'Hide sessions'"
            :data-tip="listCollapsed ? 'Show sessions' : 'Hide sessions'"
            @click="listCollapsed = !listCollapsed"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" /></svg>
          </button>
        </template>
      </SessionList>
      <SessionChat v-if="mode === 'sessions' && chosen" ref="chat" class="launcher-chat" :session-key="chosen.key" place="launcher" @leave="leaveChat" />
      <footer class="launcher-keys">
        <kbd>↑</kbd><kbd>↓</kbd> session <kbd>Enter</kbd> open <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>J</kbd> pin
        <span class="launcher-space"></span><kbd>Esc</kbd> close
      </footer>
    </div>
    <!-- New task is the Agent sessions composer itself (a draft pane): the same
         round Send, picture paste, slash menu and mode pills as every chat box. -->
    <div v-if="mode === 'new'" class="launcher-new">
      <SessionChat
        v-if="newDraft"
        class="launcher-new-chat"
        :style="{ height: `${composeHeight}px` }"
        session-key=""
        :initial-draft="newDraft"
        place="launcher-new"
        @leave="panel?.focus({ preventScroll: true })"
        @draft-state="trackDraft"
        @session-key="started"
      />
      <p v-else-if="error" class="agent-error" role="alert">{{ error }}</p>
      <p v-else class="launcher-preparing" role="status">Preparing Surveying…</p>
      <footer class="launcher-keys">
        <kbd>Enter</kbd> start <kbd>Ctrl</kbd><kbd>V</kbd> paste picture <kbd>/</kbd> skills <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>J</kbd> pin
        <span class="launcher-space"></span><kbd>Esc</kbd> close
      </footer>
    </div>
  </section>
</template>

<style scoped>
.agent-launcher.floating-panel {
  --agent-launcher-bottom: calc(var(--dock-bottom) + var(--dock-height) + 10px);
  position: fixed;
  z-index: 210;
  inset: auto 0 var(--agent-launcher-bottom);
  margin-inline: auto;
  padding: 0;
  width: min(650px, calc(100vw - 32px));
  max-height: min(78dvh, calc(100dvh - var(--agent-launcher-bottom) - 54px));
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  color: #455968;
  border: 1px solid #ffffffde;
  border-radius: 15px;
  box-shadow:
    0 26px 56px #263f5530,
    0 5px 15px #263f551a;
}
.agent-launcher:focus {
  outline: none;
}
.agent-launcher-enter-active {
  transition:
    opacity 170ms ease-out,
    transform 170ms ease-out;
}
.agent-launcher-leave-active {
  pointer-events: none;
  transition:
    opacity 135ms ease-in,
    transform 135ms ease-in;
}
.agent-launcher-enter-from,
.agent-launcher-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
header,
footer {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  padding: 9px 13px;
  border-bottom: 1px solid #e1e8ec;
  font-size: 13px;
}
.launcher-space {
  flex: 1;
}
.launcher-tabs {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: #e8eff3;
}
.launcher-tabs button {
  border: 0;
  height: 24px;
  padding: 0 10px;
  border-radius: 5px;
  color: #5d7381;
  font-size: 12px;
}
.launcher-tabs button[aria-selected="true"] {
  background: #fbfcfd;
  box-shadow: 0 1px 2px #263f5512;
  color: #273f50;
}
/* The provider sits in the header: the composer below has the model, effort
   and edit mode, exactly as in Agent sessions. */
header :deep(.launcher-provider) {
  flex: none;
  width: auto;
  height: 26px;
  padding: 0 9px;
  gap: 8px;
  border-radius: 7px;
  font-size: 12px;
}
.launcher-sessions {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: min(600px, 70dvh);
}
.launcher-list {
  flex: none;
  max-height: 42%;
}
.launcher-list .launcher-icon {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  color: #6f8998;
}
.launcher-list .launcher-icon:hover {
  background: #e4edf2;
}
/* The chevron turns over when the list folds. */
.launcher-fold svg {
  transition: transform 160ms ease-out;
}
.launcher-fold.folded svg {
  transform: rotate(180deg);
}
.launcher-chat {
  flex: 1;
  margin-top: 4px;
  border-top: 1px solid #e3eaee;
}
/* New task: only the Agent sessions dock (folder card and composer). The
   launcher header already names the task, so the chat's own header and the
   empty conversation stay out. Agent sessions keeps its own layout (tiles,
   the dock pinned to the bottom); the box is as tall as the dock measures. */
.launcher-new {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden auto;
}
.launcher-new-chat {
  flex: none;
  min-height: 0;
}
.launcher-new-chat :deep(.agent-sessions-app) {
  background: transparent;
}
.launcher-new-chat :deep(.cs-session-header),
.launcher-new-chat :deep(.cs-chat) {
  display: none;
}
.launcher-new-chat :deep(.cs-compose) {
  padding: 12px 12px 10px;
}
.launcher-new-chat :deep(.cs-dock) {
  max-height: min(52dvh, 440px);
}
/* The project folder browser sits in the flow above the cards here: the
   launcher grows with it instead of clipping a popover above the dock. */
.launcher-new-chat :deep(.cs-picker-anchor:has(> .folder-browser)) {
  position: static;
  height: auto;
  margin: 0 0 8px;
  max-width: none;
}
.launcher-new-chat :deep(.folder-browser) {
  position: relative;
  bottom: auto;
  width: 100%;
  max-height: min(36dvh, 320px);
  box-shadow: 0 1px 2px #263f5514;
}
.launcher-preparing,
.agent-error {
  margin: 0;
  padding: 18px 14px;
  font-size: 12px;
  color: #5d7381;
}
.agent-error {
  color: #80432c;
}
/* Switching tabs fades the new one in. */
.launcher-sessions,
.launcher-new {
  animation: launcher-tab-in 150ms ease-out;
}
@keyframes launcher-tab-in {
  from {
    opacity: 0;
  }
}
header .launcher-icon {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  color: #6f8998;
}
header .launcher-icon:hover:not(:disabled) {
  background: #eef3f6;
}
.launcher-icon svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.launcher-keys {
  flex: none;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-top: 1px solid #e3eaee;
  color: #8296a2;
  font-size: 11.5px;
}
.launcher-keys kbd {
  display: inline-grid;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  place-items: center;
  border: 1px solid #d6e0e6;
  border-bottom-width: 2px;
  border-radius: 4px;
  background: #fbfcfd;
  color: #5d7381;
  font: 10.5px/1 "Cascadia Code", Consolas, monospace;
}
header > button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border: 1px solid #d5e0e5;
  border-radius: 6px;
  font-size: 12px;
  white-space: nowrap;
}
header > button:hover {
  background: #e5edf2;
}
header button:disabled {
  opacity: 0.5;
}
header button:focus-visible {
  outline: 2px solid #6f8998;
  outline-offset: 1px;
}
@media (prefers-reduced-motion: reduce) {
  .agent-launcher-enter-active,
  .agent-launcher-leave-active,
  .launcher-fold svg {
    transition: none;
  }
  .launcher-sessions,
  .launcher-new {
    animation: none;
  }
}
</style>
<style>
/* Auto tint (Image, Video and Code backgrounds): the launcher frame and the
   session list sit on the dock's wallpaper glass (--wallpaper-glass and
   --dock-* in style.css), palette included, with the same instant, opaque
   hover and selected fills. The chat and composer cards keep their own
   opaque surfaces, like apps on the canvas. */
.workspace.workspace-wallpaper .agent-launcher {
  background: var(--wallpaper-glass);
  backdrop-filter: blur(22px) saturate(140%);
  -webkit-backdrop-filter: blur(22px) saturate(140%);
}
.workspace-wallpaper .agent-launcher :is(header button, .launcher-icon, .session-row) {
  transition: none;
}
/* New task is one glass (UI Maker theme-settings r3 "One glass"): the folder
   row and the composer are faint fields on the launcher's glass, not opaque
   cards stacked inside it. */
.workspace.workspace-wallpaper .agent-launcher {
  --launcher-field-base: #f7f9fa;
}
html.orvane-themed .workspace.workspace-wallpaper .agent-launcher {
  --launcher-field-base: var(--shell-surface);
}
.workspace-wallpaper .agent-launcher :is(.launcher-new-chat, .launcher-chat) :is(.cs-card, .cs-composer.agent-composer) {
  border-color: transparent;
  background: color-mix(in srgb, var(--launcher-field-base) 52%, transparent);
  box-shadow: none;
  backdrop-filter: none;
}
.workspace-wallpaper .agent-launcher :is(.launcher-new-chat, .launcher-chat) .pc-cards {
  --pc-card: color-mix(in srgb, var(--launcher-field-base) 52%, transparent);
  --pc-card-hover: color-mix(in srgb, var(--launcher-field-base) 72%, transparent);
  --pc-pressed: color-mix(in srgb, var(--launcher-field-base) 88%, transparent);
  --pc-faint: var(--launcher-muted);
}
/* The message field stays part of its glass field while typing. */
/* (Specificity beats the themed floating-panel field focus rule in style.css.) */
html .workspace.workspace-wallpaper .agent-launcher.floating-panel :is(.launcher-new-chat, .launcher-chat) .agent-composer.cs-composer > textarea:is(*, :focus) {
  background: transparent;
  box-shadow: none;
}
.workspace-wallpaper .agent-launcher :is(header button, .launcher-icon, .session-row):hover:not(:disabled) {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
.workspace-wallpaper .agent-launcher
  :is(.launcher-tabs button[aria-selected="true"], .session-row[aria-selected="true"]):is(*, :hover) {
  background: var(--dock-selected-fill);
  color: var(--dock-selected-text);
  box-shadow: none;
}
.workspace-wallpaper .agent-launcher .session-row[aria-selected="true"]
  :is(.session-title b, .session-title span, .session-state) {
  color: inherit;
}
/* Light glass with a palette: frame text follows the palette, as in the dock. */
html.orvane-themed .workspace-wallpaper:not(.wallpaper-dark) .agent-launcher
  :is(header, .launcher-tabs button:not([aria-selected="true"]), .launcher-icon, .session-row:not([aria-selected="true"]), .session-title b) {
  color: var(--shell-muted);
}
html.orvane-themed .workspace-wallpaper:not(.wallpaper-dark) .agent-launcher .launcher-tabs {
  background: var(--shell-field);
}

/* Dark wallpaper: smoked glass with light, palette-following text and faint
   light fields, like the dock and Terminal. */
.workspace.wallpaper-dark .agent-launcher {
  border-color: rgb(255 255 255 / 14%);
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher
  :is(header, header > button, .launcher-icon, .launcher-tabs button, .launcher-provider, .session-row, .session-title b, .session-search input, .launcher-preparing) {
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher
  :is(.launcher-keys, .session-label, .session-title span, .session-state, .session-search, .session-empty) {
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher .session-search input::placeholder {
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher .session-state.working {
  color: var(--dock-hover-text);
}
.workspace.wallpaper-dark .agent-launcher .session-state.waiting {
  color: #e2bf86;
}
.workspace.wallpaper-dark .agent-launcher :is(.session-error, .agent-error) {
  color: #f0a59a;
}
.workspace.wallpaper-dark .agent-launcher :is(header, .launcher-keys, .launcher-chat) {
  border-color: rgb(255 255 255 / 14%);
}
.workspace.wallpaper-dark .agent-launcher :is(header > button, .launcher-provider) {
  border-color: rgb(255 255 255 / 20%);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-tabs, .launcher-provider:not(:hover), .session-search:focus-within, kbd) {
  background: rgb(255 255 255 / 10%);
}
.workspace.wallpaper-dark .agent-launcher kbd {
  border-color: rgb(255 255 255 / 22%);
  color: var(--dock-dark-text);
}
/* New task on dark glass: light text, faint light fields and a placeholder
   strong enough to read. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .agent-sessions-app {
  --cs-strong: var(--dock-dark-text);
  --cs-muted: var(--launcher-muted);
  --cs-line: rgb(255 255 255 / 14%);
  --cs-line2: rgb(255 255 255 / 20%);
  --cs-hover: var(--dock-hover-fill);
  --cs-run: var(--dock-dark-text);
  --cs-wait: #e2bf86;
  --cs-fail: #f0a59a;
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) :is(.cs-card, .cs-composer.agent-composer) {
  background: rgb(255 255 255 / 8%);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .pc-cards {
  --pc-card: rgb(255 255 255 / 8%);
  --pc-card-hover: rgb(255 255 255 / 12%);
  --pc-pressed: rgb(255 255 255 / 12%);
  --pc-hover-border: rgb(255 255 255 / 28%);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) :is(input, textarea)::placeholder {
  color: var(--launcher-muted);
}
/* Provider, model and usage pills: faint light fields with light text. */
.workspace.wallpaper-dark .agent-launcher :is(header, :is(.launcher-new-chat, .launcher-chat))
  .select-trigger.select-trigger:not(:hover, [aria-expanded="true"]) {
  background: rgb(255 255 255 / 10%);
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .au-pill:not(.high, .full) {
  background: rgb(255 255 255 / 10%);
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cm-pill {
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cm-pill b {
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cm-pill.cm-full b {
  color: #e2bf86;
}
/* A visible text cursor on dark glass. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) :is(input, textarea) {
  caret-color: var(--dock-dark-text);
}
/* Send (enabled once there is text) uses the dock's selected fill, so the
   arrow stays dark on light instead of light on light. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn.cs-primary:not(:disabled) {
  border-color: transparent;
  background: var(--dock-selected-fill);
  color: var(--dock-selected-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn.cs-primary:not(:disabled):hover {
  background: color-mix(in oklab, var(--dock-selected-fill) 86%, #fff);
}
/* Skill chips and Save prompt: faint light chips, dock hover under the pointer. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-skill {
  background: rgb(255 255 255 / 10%);
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-skill.cs-skill-add {
  background: transparent;
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-skill:hover:not(:disabled) {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-skill.cs-skill-add:disabled {
  color: color-mix(in oklab, var(--dock-dark-text) 66%, #18242c);
}
.workspace.wallpaper-dark .agent-launcher :is(button, input):focus-visible {
  outline-color: #a9bbc6;
}
/* Sessions: the open chat sits on the same glass as the list above it. */
.workspace.workspace-wallpaper .agent-launcher .launcher-chat .agent-sessions-app {
  background: transparent;
}
/* The provider dropdown opens as dark glass over a dark wallpaper. */
.workspace.wallpaper-dark .agent-launcher-popovers .select-popover {
  background: rgb(24 36 44 / 94%);
  box-shadow: 0 10px 30px -10px rgb(0 0 0 / 45%), inset 0 0 0 1px rgb(255 255 255 / 12%);
}
html.orvane-themed .workspace.wallpaper-dark .agent-launcher-popovers .select-popover {
  background: color-mix(in srgb, color-mix(in oklab, var(--theme-accent) 32%, #18242c) 94%, transparent);
}
.workspace.wallpaper-dark .agent-launcher-popovers .select-options > button {
  color: var(--dock-dark-text);
}
.workspace.workspace-wallpaper .agent-launcher-popovers .select-options > button:is([data-highlighted="true"], :hover):not(:disabled) {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
/* The transcript scrolls under the chat header and composer: they get dense
   glass so it doesn't show through. */
.workspace.workspace-wallpaper .agent-launcher .launcher-chat :is(.cs-session-header, .cs-composer.agent-composer) {
  background: color-mix(in srgb, var(--launcher-field-base) 94%, transparent);
  backdrop-filter: blur(12px);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat :is(.cs-session-header, .cs-composer.agent-composer) {
  background: rgb(24 36 44 / 94%);
}
html.orvane-themed .workspace.wallpaper-dark .agent-launcher .launcher-chat :is(.cs-session-header, .cs-composer.agent-composer) {
  background: color-mix(in srgb, color-mix(in oklab, var(--theme-accent) 32%, #18242c) 94%, transparent);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat .cs-session-header {
  border-color: rgb(255 255 255 / 14%);
}
/* Transcript chips, code and cards on dark glass: faint light fields with
   light text instead of light fills. */
.workspace.wallpaper-dark .agent-launcher .launcher-chat
  :is(code, pre, .cs-mark, .mark, i[class^="tone-"], .ac-chip, .cs-picture):not(.detail *) {
  background-color: rgb(255 255 255 / 10%);
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat :is(.mark.tone-1, i.tone-1) {
  background-color: rgb(255 255 255 / 20%);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat pre code {
  background-color: transparent;
}
/* Links and file paths in replies: light text with a faint underline. */
.workspace.wallpaper-dark .agent-launcher .launcher-chat .chat-markdown :is(a[href], .md-path) {
  color: var(--dock-dark-text);
  text-decoration-color: rgb(255 255 255 / 40%);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat .chat-markdown :is(a[href], .md-path):hover {
  color: #ffffff;
  text-decoration-color: currentColor;
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat .chat-markdown code.md-path {
  box-shadow: inset 0 -1px rgb(255 255 255 / 40%);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat .chat-markdown code.md-path:hover {
  background-color: rgb(255 255 255 / 16%);
}
/* Readable secondary text (checked with a contrast audit: 4.5:1 for text,
   3:1 for disabled) on both glasses. */
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher {
  --launcher-muted: color-mix(in oklab, var(--dock-hover-text) 80%, var(--launcher-field-base));
}
.workspace.wallpaper-dark .agent-launcher {
  --launcher-muted: color-mix(in oklab, var(--dock-dark-text) 90%, #18242c);
}
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher
  :is(.launcher-keys, .launcher-keys kbd, .launcher-tabs button:not([aria-selected="true"]), .session-label,
      .session-row:not([aria-selected="true"]) :is(.session-title span, .session-state),
      .cs-context kbd, .au-pill:not(.high, .full), .cs-message-meta time, .total, .dur, .kind, .strip-label small,
      .cr-pct) {
  color: var(--launcher-muted);
}
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher :is(input, textarea)::placeholder {
  color: var(--launcher-muted);
}
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher .session-row:not([aria-selected="true"]) .session-title b {
  color: var(--dock-hover-text);
}
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher .cs-skill.cs-skill-add:disabled {
  color: color-mix(in oklab, var(--dock-hover-text) 64%, var(--launcher-field-base));
}
/* Dark glass: the run activity strip and the context
   percentage use the light text; UI Maker cards stay light cards with their
   own dark text. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-pct {
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat :is(.strip-label, .strip-label strong, .strip-label em, button.row strong, .state.is-running) {
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat :is(.strip-label small, .total, .dur, .kind, .state) {
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher .launcher-chat .mr-card {
  color: #455968;
}
/* The open row of a run strip gets a faint light fill on dark glass, not the
   light app fill under light text. */
.workspace.wallpaper-dark .agent-launcher .launcher-chat .strip :is(li.sel, button.row:hover) {
  background: rgb(255 255 255 / 12%);
}
/* Run details stay light panels; their headings get readable grey. */
.workspace.workspace-wallpaper .agent-launcher .launcher-chat .detail h4 {
  color: #5d7381;
}
.workspace.workspace-wallpaper .agent-launcher .launcher-chat .detail h4 button {
  color: #456477;
}
/* Disabled Save prompt: its own dimmer colour instead of the global 45%
   opacity, so it still reads. */
.workspace.workspace-wallpaper .agent-launcher .cs-skill.cs-skill-add:disabled {
  opacity: 1;
}
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher .cm-pill {
  color: var(--launcher-muted);
}
/* The selected session row's title takes the selected text colour, palette
   included. */
html .workspace.workspace-wallpaper .agent-launcher .session-row[aria-selected="true"] .session-title b {
  color: inherit;
}
/* Send's circle: disabled (no text yet) it stays clear under the pointer
   instead of turning into a light disc; the context ring reads on dark glass. */
/* Send's circle keeps a hover while disabled (no text yet), as on Plain: the
   dock's hover fill instead of a light disc under a light arrow. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn.cs-primary:disabled:hover {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
  opacity: 1;
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-track {
  stroke: rgb(255 255 255 / 22%);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-used {
  stroke: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-wrap.high .cr-used {
  stroke: #e2bf86;
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-wrap.full .cr-used {
  stroke: #f0a59a;
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cr-pct:is(:hover, [aria-expanded="true"]) {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
/* The chat's account label (e.g. "Default", locked) in the composer. */
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-acct-lock {
  border-color: rgb(255 255 255 / 26%);
  color: var(--launcher-muted);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-acct-lock b {
  color: var(--dock-dark-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-acct-lock svg {
  color: var(--launcher-muted);
}
html .workspace.wallpaper-dark .agent-launcher .launcher-chat .ac-chip.ac-chip:is(:hover, [aria-expanded="true"]) {
  background-color: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
/* The composer's menus (account, model, effort, usage, context) open at page
   level (outside the workspace), so they get the dark glass values directly
   while the launcher is open on a dark wallpaper: the same glass, text and
   hover as the provider menu. */
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) {
  --pop-bg: rgb(24 36 44 / 94%);
  --pop-text: #dfe8ed;
  --pop-hover: #4a6271;
  --pop-hover-text: #f7fafc;
  border-color: rgb(255 255 255 / 14%);
  background: var(--pop-bg);
  backdrop-filter: blur(18px);
  color: var(--pop-text);
  box-shadow: 0 14px 34px -12px rgb(0 0 0 / 55%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover):not(.ac-menu) {
  box-shadow: 0 10px 30px -10px rgb(0 0 0 / 45%), inset 0 0 0 1px rgb(255 255 255 / 12%);
}
html.orvane-themed:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) {
  --pop-bg: color-mix(in srgb, color-mix(in oklab, var(--theme-accent) 32%, #18242c) 94%, transparent);
  --pop-text: oklch(from var(--theme-text) 0.92 min(c, 0.035) h);
  --pop-hover: color-mix(in oklab, var(--theme-accent) 62%, #18242c);
  --pop-hover-text: oklch(from var(--theme-text) 0.96 min(c, 0.035) h);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu
  :is(.ac-head p, .ac-item, kbd) {
  color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu
  :is(.ac-head small, .ac-head code, .ac-sect, .ac-item small, .ac-item svg, .ac-foot) {
  color: color-mix(in oklab, var(--pop-text) 90%, #18242c);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu :is(.ac-head, .ac-foot) {
  border-color: rgb(255 255 255 / 14%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu :is(code, kbd) {
  border-color: rgb(255 255 255 / 22%);
  background: rgb(255 255 255 / 10%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu .ac-item:is(:hover, .active):not([aria-disabled="true"]) {
  background: var(--pop-hover);
  color: var(--pop-hover-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu .ac-item:is(:hover, .active):not([aria-disabled="true"]) :is(small, svg, kbd) {
  color: inherit;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu .ac-item[aria-disabled="true"] {
  color: color-mix(in oklab, var(--pop-text) 70%, #18242c);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) body > .ac-menu .ac-item:is(:hover, .active):not([aria-disabled="true"]) kbd {
  background: transparent;
}
/* On light wallpaper the menu stays light; its grey help text gets darker. */
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) body > .ac-menu
  :is(.ac-head small, .ac-head code, .ac-sect, .ac-item small, .ac-foot) {
  color: #5d7381;
}
/* Model, effort, usage and context popups on dark glass: light text, faint
   light lines, tracks and fields, and the dark glass hover. */
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) {
  --pop-muted: color-mix(in oklab, var(--pop-text) 90%, #18242c);
  --pop-line: rgb(255 255 255 / 14%);
  --pop-field: rgb(255 255 255 / 10%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.select-options > button, .select-no-results, .cm-levels button.on, header strong, .au-head b, .au-row em, dt, footer button, footer code) {
  color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(header, .cm-ends, .cm-levels button, .au-head small, .au-row small, .au-empty, dd, footer, footer span) {
  color: var(--pop-muted);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) footer {
  border-top-color: var(--pop-line);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  .select-options > button:is([data-highlighted="true"], :hover):not(:disabled),
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) footer button:hover:not(:disabled) {
  background: var(--pop-hover);
  color: var(--pop-hover-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .select-options > button[aria-selected="true"] {
  color: var(--pop-hover-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .select-search {
  border-color: var(--pop-line);
  background: var(--pop-field);
  color: var(--pop-text);
  caret-color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .select-search::placeholder {
  color: var(--pop-muted);
}
/* The project folder browser's search field, focused or not. */
html:has(.workspace.wallpaper-dark .agent-launcher) .agent-launcher .folder-browser .fb-search input.fb-input:is(*, :focus) {
  background-color: var(--pop-field);
  box-shadow: none;
  color: var(--pop-text);
  caret-color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark .agent-launcher) .agent-launcher .folder-browser .fb-search input.fb-input::placeholder {
  color: var(--pop-muted);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) :is(kbd, .cr-pop footer button) {
  border-color: rgb(255 255 255 / 22%);
  background: var(--pop-field);
  color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) footer button:disabled {
  color: color-mix(in oklab, var(--pop-text) 66%, #18242c);
}
/* Effort slider, usage bars and the context stack: faint light tracks with
   light fills, warning colours kept. */
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) :is(.cm-track::before, .au-bar, .cr-stack) {
  background: rgb(255 255 255 / 16%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) :is(.cm-fill, .au-bar i) {
  background: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .cm-notch {
  background: rgb(255 255 255 / 34%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .cm-knob {
  background: var(--pop-hover-text);
  box-shadow: 0 0 0 1.5px var(--pop-hover), 0 2px 5px rgb(0 0 0 / 35%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .au-row.high em {
  color: #e2bf86;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .au-row.high .au-bar i {
  background: #e2bf86;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .au-row.full em {
  color: #f0a59a;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .au-row.full .au-bar i {
  background: #f0a59a;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .cached {
  background: #dfe8ed;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .added {
  background: #a9bbc6;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .output {
  background: #6f8998;
}
/* Light wallpaper: the popups stay light and their hovers use the launcher's
   own hover fill and text. */
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) {
  --pop-hover: #d8e6ee;
  --pop-hover-text: #273f50;
}
html.orvane-themed:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) {
  --pop-hover: var(--shell-hover);
  --pop-hover-text: var(--shell-strong);
}
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.select-options > button:is([data-highlighted="true"], :hover), .ac-item:is(:hover, .active):not([aria-disabled="true"]), footer button:hover,
      .ap-opt.active:not([aria-selected="true"], .off), .ap-add:hover, .cs-continue-list > button[data-highlighted="true"]:not([aria-disabled="true"])):not(:disabled) {
  background: var(--pop-hover);
  color: var(--pop-hover-text);
}
/* Light popups' grey labels (effort levels, key hints, disabled Use default)
   read on the light glass. */
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.cm-levels button:not(.on), .cs-menu-kbd, .ap-name small, .ap-path, .ap-use > span:first-child, .ap-add span, .cs-continue-list small, .cs-continue-search) {
  color: #5d7381;
}
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) footer button:disabled {
  color: #7a8f9b;
}

/* Every other button in a launcher popup (account rows, Add a Claude account,
   menu items) hovers with the same fill and text, on light and dark glass, in
   place of the palette's generic light hover. Effort level labels have no
   fill, as on Plain. Grey details inside take the hover text. */
html:has(.workspace.workspace-wallpaper :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  button:not(:disabled, [aria-disabled="true"], .cm-levels button, .cr-pop footer button):hover {
  background-color: var(--pop-hover);
  color: var(--pop-hover-text);
}
html:has(.workspace.workspace-wallpaper :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(button:not(:disabled, [aria-disabled="true"], .cm-levels button, .cr-pop footer button):hover, .ap-opt.active:not(.off), .cs-menu [role="menuitem"]:focus-visible)
  :is(small, span:not(.ap-meter), em, b, svg, .ap-name small, .ap-path, .ap-use > span:first-child, .cs-menu-kbd, kbd) {
  color: inherit;
}
html:has(.workspace.workspace-wallpaper :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(button:not(:disabled, [aria-disabled="true"]):hover, .ap-opt.active:not(.off)) kbd {
  border-color: color-mix(in srgb, currentColor 30%, transparent);
  background: transparent;
}
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) footer button:disabled {
  opacity: 1;
}

/* The ⋯ session menu, the Continue picker and the account picker on dark
   glass: the same text, lines, fields and hover as the other popups. */
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.cs-menu [role="menuitem"], .ap-name b, .ap-opt, .cs-continue-search input, .cs-continue-list > button, .cs-continue-dest, .ap-use em) {
  color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.ap-pop header, .ap-pop header span, .ap-name small, .ap-path, .ap-use > span:first-child, .ap-add, .ap-add span, .ap-add svg,
      .ap-opt.off .ap-name b, .ap-signin.muted, .cs-continue-group, .cs-continue-search, .cs-continue-list small, .cs-continue-list > button[aria-disabled="true"],
      .cs-continue-empty, .cs-continue-dest svg, .cs-menu-kbd) {
  color: var(--pop-muted);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .cs-continue-search input::placeholder {
  color: var(--pop-muted);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.ap-pop header, .ap-pop footer, .cs-continue-search, .cs-continue-dest, .cs-menu hr) {
  border-color: var(--pop-line);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover).ap-pop,
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover).cs-continue {
  border-color: rgb(255 255 255 / 14%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.cs-menu [role="menuitem"]:is(:hover, :focus-visible), .ap-opt.active:not([aria-selected="true"], .off), .ap-add:hover,
      .cs-continue-list > button[data-highlighted="true"]:not([aria-disabled="true"])) {
  background: var(--pop-hover);
  color: var(--pop-hover-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover)
  :is(.cs-menu [role="menuitem"]:is(:hover, :focus-visible), .ap-opt.active, .ap-add:hover, .cs-continue-list > button[data-highlighted="true"]) :is(small, span, svg, em, b, .cs-menu-kbd) {
  color: inherit;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-opt[aria-selected="true"] {
  background: var(--pop-field);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-meter {
  background: rgb(255 255 255 / 16%);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-meter i {
  background: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-use.warn em {
  color: #e2bf86;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-use.warn .ap-meter i {
  background: #e2bf86;
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-signin:not(.muted) {
  border-color: rgb(255 255 255 / 22%);
  background: var(--pop-field);
  color: var(--pop-text);
}
html:has(.workspace.wallpaper-dark :is(.agent-launcher, .groups-panel)) :is(body > .select-popover, .agent-launcher .select-popover) .ap-error {
  color: #f0a59a;
}
/* A hovered ⋯ menu item's key hint takes the item's hover text. */
.workspace.workspace-wallpaper .agent-launcher .cs-menu [role="menuitem"]:is(:hover, :focus-visible) .cs-menu-kbd {
  color: inherit;
}
/* Send while there is no text yet: dimmed, but the arrow still reads on the
   light glass. */
.workspace.workspace-wallpaper:not(.wallpaper-dark) .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn.cs-primary:disabled {
  opacity: 0.62;
}
/* A failed call's cross in a run strip uses the dark glass error colour. */
.workspace.wallpaper-dark .agent-launcher .launcher-chat .state.is-failed .cross {
  color: #f0a59a;
}
/* The Account pill in New task (Claude): its label follows the pill's text,
   at rest and hovered, like the model pill next to it. */
.workspace.workspace-wallpaper .agent-launcher .ap-trigger :is(.ap-label, .ap-label b) {
  color: inherit;
}
/* Hovers on glass (checked for every control with a forced-hover audit):
   pills, model and provider triggers and run strip headers take the dock's
   hover fill and text, on light and dark wallpaper. */
html .workspace.workspace-wallpaper .agent-launcher :is(header, .launcher-new-chat, .launcher-chat)
  .select-trigger.select-trigger:is(:hover, [aria-expanded="true"]),
html .workspace.workspace-wallpaper .agent-launcher :is(.launcher-new-chat, .launcher-chat)
  :is(.cm-pill:is(:hover, [aria-expanded="true"]), .run-activity > summary:hover),
html .workspace.workspace-wallpaper .agent-launcher :is(.launcher-new-chat, .launcher-chat)
  .au-pill:not(.high, .full):is(:hover, [aria-expanded="true"]) {
  background: var(--dock-hover-fill);
  color: var(--dock-hover-text);
}
/* Transcript warnings (e.g. skipped oversized records) on dark glass use the
   dark glass warning colour. */
.workspace.wallpaper-dark .agent-launcher .launcher-chat .cs-warning {
  color: #e2bf86;
}
html .workspace.workspace-wallpaper .agent-launcher :is(.launcher-new-chat, .launcher-chat)
  :is(.cm-pill:is(:hover, [aria-expanded="true"]), .run-activity > summary:hover) :is(b, strong, span, small) {
  color: inherit;
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn:not(.cs-primary):hover:not(:disabled) {
  color: var(--dock-hover-text);
}
.workspace.wallpaper-dark .agent-launcher :is(.launcher-new-chat, .launcher-chat) .cs-btn:hover:not(:disabled) kbd {
  background: transparent;
  color: inherit;
}
/* A hovered session row lifts its folder and time to the hover text too. */
.workspace.workspace-wallpaper .agent-launcher .session-row:hover:not([aria-selected="true"]) :is(.session-title span, .session-state, .session-title b) {
  color: inherit;
}
html:has(.workspace.workspace-wallpaper:not(.wallpaper-dark) :is(.agent-launcher, .groups-panel)) body > .ac-menu .ac-item:is(:hover, .active) small {
  color: inherit;
}
/* UI Maker cards in a transcript stay light cards: their key hints keep the
   light-card style (not the dark-glass one), and their grey labels read. */
html .workspace.workspace-wallpaper .agent-launcher .launcher-chat .mr-card kbd {
  border-color: #c9d6de;
  background: #fbfcfd;
  color: #456477;
}
html .workspace.workspace-wallpaper .agent-launcher .launcher-chat .mr-card :is(.mr-tag, .mr-hint) {
  color: #4f6574;
}
</style>
