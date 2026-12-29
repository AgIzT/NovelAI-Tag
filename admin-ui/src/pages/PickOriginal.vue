<script setup>
import { computed } from 'vue';
import { hasOriginalParams } from '../media.js';

const props = defineProps({ item: Object });
const count = computed(() => props.item.images.filter(hasOriginalParams).length);
const all = computed(() => count.value === props.item.images.length);
</script>

<template>
  <span v-if="count" class="chip pick-original" :class="all ? 'green' : 'amber'"
        :title="all ? '每张图都含已验证的生成参数' : count + ' 张含已验证的生成参数，共 ' + item.images.length + ' 张'">
    {{ all ? '原图' : '原图 ' + count + '/' + item.images.length }}
  </span>
</template>
