<script setup>
import { computed } from 'vue';
import { protectedKey, useImage } from '../media.js';

const props = defineProps({ image: Object, eager: Boolean });
const width = computed(() => props.image?.width || 832);
const height = computed(() => props.image?.height || 1216);
const { src, failed } = useImage(() => props.image?.file);
</script>

<template>
  <span class="ph" :class="{empty: !image}" :style="{aspectRatio: image ? width + '/' + height : '3/4'}"
        :data-size="image && (width + '×' + height)">
    <span v-if="failed" class="ph-failed">图片加载失败</span>
    <img v-else-if="image?.file" :src="src || undefined" :loading="eager ? 'eager' : 'lazy'"
         :data-protected-image="protectedKey(image.file) || undefined" alt="" @error="failed = true">
  </span>
</template>
