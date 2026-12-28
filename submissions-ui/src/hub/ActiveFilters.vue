<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('hub');
defineProps({ labels: Array });
</script>

<template>
  {{ labels.join(' / ') }}<button type="button" class="hub-chip ui-press" data-hub-reset>{{ uiText('清除筛选') }}</button>
</template>
