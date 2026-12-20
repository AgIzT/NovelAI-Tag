<script setup>
defineProps({ stats: { type: Object, required: true }, compact: Boolean });
const short = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('zh-CN');
</script>

<template>
  <span class="msb-stats" :class="{ 'is-compact': compact }">
    <span>查看 <b>{{ (compact ? short : full).format(stats.views) }}</b></span>
    <span>{{ compact ? '复制' : '提示词复制' }} <b>{{ (compact ? short : full).format(stats.copies) }}</b></span>
  </span>
</template>
