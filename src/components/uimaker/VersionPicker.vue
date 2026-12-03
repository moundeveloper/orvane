<script setup>
// The component's versions, beside the section tabs: step back and forward,
// or open the list. The open version is the filled one; the newest carries a
// Latest tag, and an older open version offers a jump back to it.
import { computed, nextTick, ref } from 'vue';
import UiIcon from './UiIcon.vue';
import { usePopover } from '../pickers/usePopover';
import { vMotion } from '../../motion';

const props = defineProps({
  versions: Array, value: Number, counts: Object,
  /** Version shown on the right side of a comparison, if any. */
  compared: Number,
  disabled: Boolean,
});
const emit = defineEmits(['select']);
const trigger = ref(), popover = ref();
const rows = computed(() => [...(props.versions ?? [])].reverse());
const latest = computed(() => props.versions?.at(-1)?.n);
const at = computed(() => props.versions?.findIndex(v => v.n === props.value) ?? -1);
const prev = computed(() => props.versions?.[at.value - 1]);
const next = computed(() => props.versions?.[at.value + 1]);
const current = computed(() => props.versions?.[at.value]);
const { open, style, show, close } = usePopover(trigger, popover, Math.min(320, rows.value.length * 44 + 12), { width: 24 });
const highlighted = ref(0);
const summary = v => v.response?.summary || (v.n === 1 ? 'Starting point' : 'Iteration ' + v.n);
function toggle() {
  highlighted.value = Math.max(0, rows.value.findIndex(v => v.n === props.value));
  show();
  void nextTick(() => popover.value?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: 'nearest' }));
}
function choose(n) {
  close(true);
  if (n !== props.value) emit('select', n);
}
function key(event) {
  if (event.key === 'Escape') { close(true); event.preventDefault(); }
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1;
    highlighted.value = Math.max(0, Math.min(rows.value.length - 1, highlighted.value + step));
    void nextTick(() => popover.value?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: 'nearest' }));
    event.preventDefault();
  } else if (event.key === 'Enter') {
    const row = rows.value[highlighted.value];
    if (row) choose(row.n);
    event.preventDefault();
  } else return;
  event.stopPropagation();
}
</script>

<template>
<div class="vpick" role="group" aria-label="Versions">
  <button type="button" class="vstep" :disabled="disabled || !prev" :title="prev ? `v${prev.n} (Alt+←)` : 'No older version'"
    aria-label="Previous version" @click="emit('select', prev.n)">‹</button>
  <button ref="trigger" type="button" class="vtrigger" :class="{ old: value !== latest }" :disabled="disabled || !current"
    aria-haspopup="listbox" :aria-expanded="open" :title="current ? summary(current) : ''"
    @click.stop="toggle" @keydown.down.prevent="toggle">
    <span class="who" :class="{ ai: current?.response }" aria-hidden="true"></span>
    <b>v{{ value ?? '–' }}</b>
    <span v-if="current && value === latest" class="vtag latest">Latest</span>
    <span v-else-if="current" class="vtag">of v{{ latest }}</span>
    <svg class="vchev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>
  <button type="button" class="vstep" :disabled="disabled || !next" :title="next ? `v${next.n} (Alt+→)` : 'No newer version'"
    aria-label="Next version" @click="emit('select', next.n)">›</button>
  <button v-if="current && value !== latest" type="button" class="vjump" :disabled="disabled"
    :title="`Open the latest version, v${latest}`" @click="emit('select', latest)">Go to v{{ latest }}</button>
  <Teleport to="body">
    <div v-if="open" ref="popover" class="select-popover um-versions" v-motion="{ kind: 'popover' }" :style="style"
      role="listbox" aria-label="Versions" tabindex="-1" @pointerdown.stop @wheel.stop @keydown="key">
      <button v-for="(row, index) in rows" :key="row.n" type="button" role="option" :aria-selected="row.n === value"
        :data-highlighted="index === highlighted" @pointerenter="highlighted = index" @click="choose(row.n)">
        <span class="who" :class="{ ai: row.response }" :title="row.response ? 'Delivered by the agent' : 'Starting point'"></span>
        <b>v{{ row.n }}</b>
        <span class="vsum">{{ summary(row) }}</span>
        <small v-if="counts?.[row.n]" class="vnotes">{{ counts[row.n] }} {{ counts[row.n] === 1 ? 'note' : 'notes' }}</small>
        <span v-if="row.n === compared" class="vtag cmp">Right side</span>
        <span v-if="row.n === latest" class="vtag latest">Latest</span>
        <UiIcon v-if="row.n === value" name="check" class="vcheck" />
      </button>
    </div>
  </Teleport>
</div>
</template>
