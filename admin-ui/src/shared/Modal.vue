<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';

defineProps({ title: String, busy: Boolean });
const emit = defineEmits(['close']);
const element = ref(null);
onMounted(() => element.value.showModal());
onBeforeUnmount(() => element.value?.close());
</script>

<template>
  <dialog ref="element" :aria-label="title" @cancel.prevent="!busy && emit('close')" @close="emit('close')">
    <div class="dlg-head">
      <h2>{{ title }}</h2>
      <button class="btn sm ghost" type="button" aria-label="关闭" :disabled="busy" @click="emit('close')">关闭</button>
    </div>
    <slot />
    <div v-if="$slots.footer" class="dlg-foot"><slot name="footer" /></div>
  </dialog>
</template>
