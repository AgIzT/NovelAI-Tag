<script setup>
import { panelLanguage } from './panel-language.js';

const { uiText } = panelLanguage('mine');
defineProps({ stats: { type: Object, required: true }, compact: Boolean });
const short = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('zh-CN');
</script>

<template>
  <span class="msb-stats" :class="{ 'is-compact': compact }">
    <span>{{ uiText('查看') }} <b>{{ (compact ? short : full).format(stats.views) }}</b></span>
    <span>{{ compact ? uiText('复制') : uiText('提示词复制') }} <b>{{ (compact ? short : full).format(stats.copies) }}</b></span>
  </span>
</template>
