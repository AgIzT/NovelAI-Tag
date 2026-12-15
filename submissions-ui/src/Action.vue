<script setup>
import { computed, inject } from 'vue';
const props = defineProps({
  item: { type: Object, required: true }, action: { type: String, required: true }, disabled: Boolean,
});
const { p, act } = inject('submissions');
const busy = computed(() => p.busy.get(props.item.row.id));
const waiting = computed(() => busy.value === props.action);
const submit = computed(() => props.action === 'save');
function click(event) {
  if (waiting.value) event.preventDefault();
  else if (!submit.value) void act(props.item, props.action, event.currentTarget);
}
</script>

<template>
  <button :type="submit ? 'submit' : 'button'" :form="submit ? 'ownerEditForm' : undefined"
    class="ui-press msb-btn" :data-owner-action="action" :data-id="item.row.id"
    :disabled="disabled || (busy && !waiting) || (p.claiming && action !== 'cancel')"
    :aria-busy="waiting || undefined" :aria-disabled="waiting || undefined" @click="click">
    <span v-if="waiting" class="ui-loader" aria-hidden="true"></span><slot />
  </button>
</template>
