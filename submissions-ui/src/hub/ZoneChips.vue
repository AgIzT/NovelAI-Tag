<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('hub');
defineProps({ zones: Object, mobile: Boolean });
</script>

<template>
  <button type="button" class="hub-chip ui-press" data-hub-zone="sfw" :aria-pressed="zones.current === 'sfw'">{{ uiText('常规') + (mobile ? '' : ' ') }}<em v-if="!mobile">{{ zones.safe }}</em></button>
  <button type="button" class="hub-chip ui-press hub-zone-nsfw" data-hub-zone="nsfw"
    :aria-pressed="zones.current === 'nsfw'" :data-locked="zones.lock ? '' : null" :title="zones.lock || null">
    <svg v-if="zones.lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>{{ mobile || zones.lock ? 'NSFW' : 'NSFW ' }}<em v-if="!mobile && !zones.lock">{{ zones.adult }}</em>
  </button>
</template>
