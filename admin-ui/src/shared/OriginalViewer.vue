<script setup>
import { ref, watch } from 'vue';
import { fetchAsset } from '../api.js';
import { original } from '../media.js';
import Modal from './Modal.vue';

const src = ref('');
const error = ref('');
watch(original, async (image, _, cleanup) => {
  src.value = error.value = '';
  if (!image) return;
  const controller = new AbortController();
  let objectUrl;
  cleanup(() => {
    controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  });
  try {
    const blob = await fetchAsset(image.key, controller.signal);
    if (!controller.signal.aborted) src.value = objectUrl = URL.createObjectURL(blob);
  } catch {
    if (!controller.signal.aborted) error.value = '原图加载失败，关闭后重试';
  }
}, { immediate: true });
</script>

<template>
  <Modal v-if="original" class="viewer" :title="original.title" @close="original = null">
    <div class="viewer-body">
      <img v-if="src" :src="src" :alt="original.title">
      <p v-else class="muted" role="status">{{ error || '正在加载原图…' }}</p>
    </div>
  </Modal>
</template>
