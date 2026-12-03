<script setup>
// UI Maker Lab: the variants of one round side by side as tabs, live and
// interactive. Agents write rounds and variants through the uimaker_lab_*
// MCP tools; picking a variant saves it as the component's next iteration.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { labUrl } from './editor.js';
import { forwardCanvasZoom } from './overlay.js';
import { adoptScrollbars } from '../../scrollbars';
import { usePopover } from '../pickers/usePopover';
import { vMotion } from '../../motion';

const props = defineProps({ model: Object, editor: Object, zoom: Number });
const ui = props.model.ui;
const rounds = computed(() => props.model.lab[ui.c] ?? []);
const open = computed(() => rounds.value.find(r => r.status === 'open'));
const round = computed(() => rounds.value.find(r => r.id === ui.labRound));
const variant = computed(() => round.value?.variants.find(v => v.id === ui.labVariant));

// Follow the work: a newly opened round is shown as soon as it appears, and
// a round always has a tab selected once it has variants.
watch(() => [ui.c, open.value?.id], ([c, openId], previous) => {
  const [lastC, lastOpen] = previous ?? [];
  if (c !== lastC || !round.value || (openId && openId !== lastOpen)) ui.labRound = openId ?? rounds.value[0]?.id ?? null;
}, { immediate: true });
watch(() => [round.value?.id, round.value?.variants.length], () => {
  if (round.value && !variant.value) ui.labVariant = round.value.picked ?? round.value.variants[0]?.id ?? null;
}, { immediate: true });

// Once a variant is picked, only it stays as a tab; the others move to the
// Discarded list, where they can still be opened.
const picked = computed(() => round.value?.status === 'picked' ? round.value.picked : null);
const tabs = computed(() => picked.value ? round.value.variants.filter(v => v.id === picked.value) : round.value?.variants ?? []);
const discarded = computed(() => picked.value ? round.value.variants.filter(v => v.id !== picked.value) : []);
const viewingDiscarded = computed(() => discarded.value.some(v => v.id === ui.labVariant));

// The pick and its later iterations: from the version it was saved as up to
// the next round's pick. Each opens in Review.
const versions = computed(() => props.model.versions[ui.c] ?? []);
const latest = computed(() => versions.value.at(-1)?.n);
const lineage = computed(() => {
  const from = round.value?.status === 'picked' ? round.value.pickedAs : null;
  if (!from) return [];
  const later = rounds.value.filter(r => r.status === 'picked' && r.pickedAs > from).map(r => r.pickedAs);
  const until = later.length ? Math.min(...later) : Infinity;
  return versions.value.filter(v => v.n >= from && v.n < until).map(v => v.n);
});
const shownLineage = computed(() => lineage.value.length > 5 ? [lineage.value[0], null, ...lineage.value.slice(-3)] : lineage.value);
function openInReview(n) {
  props.editor.setMode('review');
  props.editor.openVersion(n);
}

const discardTrigger = ref(), discardList = ref();
const discardMenu = usePopover(discardTrigger, discardList, 200, { width: 16, alignEnd: true });
const discardOpen = discardMenu.open, discardStyle = discardMenu.style;
function openDiscarded(id) {
  ui.labVariant = id;
  discardMenu.close(true);
}
function showDiscarded() {
  discardMenu.show();
  void nextTick(() => discardList.value?.querySelector('button')?.focus({ preventScroll: true }));
}

const src = computed(() => variant.value && labUrl(ui.c, round.value.id, variant.value.id, variant.value.mtime));
const picking = ref(false);
let stopPreviewPan;
watch(src, () => stopPreviewPan?.());
onBeforeUnmount(() => stopPreviewPan?.());

function loadPreview(frame) {
  stopPreviewPan?.();
  const doc = frame.contentDocument;
  if (!doc) return;
  adoptScrollbars(doc);
  forwardCanvasZoom(frame);

  // Live previews receive these gestures in their own document. Use the
  // same canvas events as other embedded apps.
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let drag;
  doc.addEventListener('pointerdown', event => {
    if (event.button !== 1) return;
    event.preventDefault();
    doc.documentElement.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY };
  }, options);
  doc.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId || !(event.buttons & 4)) return;
    const dx = event.screenX - drag.x, dy = event.screenY - drag.y;
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY };
    if (dx || dy) window.dispatchEvent(new CustomEvent('orvane-canvas-pan', { detail: { dx, dy } }));
  }, options);
  doc.addEventListener('lostpointercapture', event => {
    if (drag?.id === event.pointerId) drag = undefined;
  }, options);
  doc.addEventListener('auxclick', event => {
    if (event.button === 1) event.preventDefault();
  }, options);

  let spaceHeld = false;
  function releaseSpace() {
    if (!spaceHeld) return;
    spaceHeld = false;
    window.dispatchEvent(new CustomEvent('orvane:space', { detail: false }));
  }
  doc.addEventListener('keydown', event => {
    if (spaceHeld || event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey ||
        event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])')) return;
    spaceHeld = true;
    window.dispatchEvent(new CustomEvent('orvane:space', { detail: true }));
  }, options);
  doc.addEventListener('keyup', event => {
    if (event.code === 'Space') releaseSpace();
  }, options);
  doc.defaultView?.addEventListener('blur', releaseSpace, { signal: listeners.signal });
  stopPreviewPan = () => {
    releaseSpace();
    listeners.abort();
    stopPreviewPan = undefined;
  };
}
async function pick() {
  picking.value = true;
  try { await props.editor.labPick(round.value.id, variant.value.id); }
  finally { picking.value = false; }
}
</script>

<template>
<section class="lab" aria-label="Lab">
  <header v-if="round" class="lab-bar">
    <span class="lab-kind">{{ round.kind === 'new' ? 'New' : 'Redesign' }}</span>
    <b class="lab-title" :title="round.title">{{ round.title }}</b>
    <div v-if="tabs.length" class="pills lab-tabs" role="tablist" aria-label="Variants">
      <button v-for="(item, index) in tabs" :key="item.id" role="tab" :class="{ on: item.id === ui.labVariant }"
        :aria-selected="item.id === ui.labVariant" :title="index < 9 ? `${item.label} (${index + 1})` : item.label"
        @click="ui.labVariant = item.id">{{ item.label }}<span v-if="item.id === picked" class="lab-won" aria-label="picked"></span></button>
    </div>
    <span v-if="viewingDiscarded" class="chip lab-discarded-chip">{{ variant.label }} · discarded</span>
    <div v-if="lineage.length" class="lab-lineage" role="group" aria-label="The pick and its later versions">
      <span class="lab-lineage-label">Picked as</span>
      <template v-for="(n, index) in shownLineage" :key="n ?? 'gap'">
        <span v-if="index" class="lab-lineage-sep" aria-hidden="true">›</span>
        <span v-if="n === null" class="lab-lineage-gap">…</span>
        <button v-else type="button" :title="`Open v${n} in Review`" @click="openInReview(n)">
          v{{ n }}<span v-if="n === latest" class="lab-lineage-latest">Latest</span>
        </button>
      </template>
    </div>
    <div class="spacer"></div>
    <button v-if="discarded.length" ref="discardTrigger" type="button" class="btn lab-discarded" :class="{ on: viewingDiscarded }"
      aria-haspopup="listbox" :aria-expanded="discardOpen" @click.stop="showDiscarded">Discarded {{ discarded.length }}</button>
    <span v-if="round.status === 'closed'" class="chip">Closed</span>
    <button v-else-if="round.status !== 'picked'" class="btn primary" :disabled="!variant || picking" @click="pick">Pick</button>
    <Teleport to="body">
      <div v-if="discardOpen" ref="discardList" class="select-popover um-discarded" v-motion="{ kind: 'popover' }"
        :style="discardStyle" role="listbox" aria-label="Discarded variants" @pointerdown.stop @wheel.stop
        @keydown.esc.stop.prevent="discardMenu.close(true)">
        <button v-for="item in discarded" :key="item.id" type="button" role="option" :aria-selected="item.id === ui.labVariant"
          @click="openDiscarded(item.id)">{{ item.label }}</button>
        <button v-if="viewingDiscarded" type="button" role="option" aria-selected="false" class="um-discarded-back" @click="openDiscarded(picked)">Back to the pick</button>
      </div>
    </Teleport>
  </header>
  <div class="lab-stage" :style="{ '--lab-zoom': zoom }">
    <div v-if="src" class="lab-scroll">
      <div class="lab-preview">
        <iframe :key="src" :src="src" :title="variant.label" @load="loadPreview($event.target)"></iframe>
      </div>
    </div>
    <p v-else class="lab-empty">{{ round ? 'No variants yet' : 'No rounds yet' }}</p>
  </div>
</section>
</template>
