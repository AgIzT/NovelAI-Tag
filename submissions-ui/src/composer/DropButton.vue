<script setup>
import { computed, inject } from 'vue';
import { pickImageLabel } from '@site/community/compose-display.js';
import { SUBMISSION_LIMITS } from '@site/community/submission-limits.js';

defineEmits(['pick']);
const { p } = inject('composer');
const limit = SUBMISSION_LIMITS.imageCount;
const label = computed(() => {
  const count = p.files.length;
  if (p.parsing) return count ? '读取中…' : '正在读取图片…';
  if (!count) return pickImageLabel();
  if (count >= limit) return '已满';
  return p.mode === 'batch' ? '继续添加图片' : '加图';
});
</script>

<template>
  <button id="subDrop" class="sub-drop ui-press" type="button" :disabled="p.fixed || p.files.length >= limit"
    :aria-label="p.files.length >= limit ? '已满 ' + limit + ' 张' : label" @click="$emit('pick')">
    <span class="sub-drop-plus" aria-hidden="true">＋</span>
    <strong aria-live="polite">{{ label }}</strong>
    <span>可粘贴图片 · 最多 {{ limit }} 张 PNG、JPEG 或 WebP，单张 {{ SUBMISSION_LIMITS.origBytes / 1024 / 1024 }} MB 以内，自动读取生成参数</span>
  </button>
</template>
