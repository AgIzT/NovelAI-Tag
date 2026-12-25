<script setup>
import { computed, ref } from 'vue';

const props = defineProps({ kind: String, label: String, options: Object, selected: String });
const emit = defineEmits(['select']);
const group = ref(null);
const values = computed(() => Object.keys(props.options));
function move(event, index) {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  const size = values.value.length;
  const at = event.key === 'Home' ? 0 : event.key === 'End' ? size - 1
    : step ? (index + step + size) % size : -1;
  if (at < 0) return;
  event.preventDefault();
  emit('select', values.value[at]);
  group.value.querySelectorAll('button')[at].focus();
}
</script>

<template>
  <div ref="group" class="tag-relay-segment" role="radiogroup" :aria-label="label"
    :style="{ '--seg-n': values.length, '--seg-i': values.indexOf(selected) }">
    <span class="tag-relay-segment-slider" aria-hidden="true"></span>
    <button v-for="(value, index) in values" :key="value" class="ui-press" type="button" role="radio"
      :data-format="kind === 'format' ? value : undefined" :data-join="kind === 'join' ? value : undefined"
      :aria-checked="value === selected" :tabindex="value === selected ? 0 : -1"
      @click="emit('select', value)" @keydown="move($event, index)">{{ options[value] }}</button>
  </div>
</template>
