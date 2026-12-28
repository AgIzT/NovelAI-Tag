<script setup>
import { panelLanguage } from '../panel-language.js';
import { inject } from 'vue';
import { NSFW_SUBMISSIONS_CLOSED } from '@site/community/constants.js';

const { uiText } = panelLanguage('compose');
const { p, pickZone } = inject('composer');
</script>

<template>
  <p class="compose-nsfw-note" :hidden="p.zoneOpen || p.zoneBlocked">{{ NSFW_SUBMISSIONS_CLOSED }}</p>
  <div id="subZone" class="compose-zone" :hidden="!p.zoneOpen && !p.zoneBlocked">
    <div class="seg-tabs compose-zone-seg" role="radiogroup" :aria-label="uiText('投到哪个区')"
      :class="{ 'is-nsfw': p.zone === 'nsfw' }" :style="{ '--seg-index': p.zone === 'nsfw' ? '1' : '0' }">
      <button v-for="(label, zone) in { sfw: uiText('常规区'), nsfw: uiText('NSFW 区') }" :key="zone"
        type="button" role="radio" :data-zone="zone" :aria-checked="p.zone === zone"
        :disabled="p.zoneBlocked ? (zone === 'nsfw' || p.sealed) : p.fixed"
        @click="pickZone(zone, $event.currentTarget)">{{ label }}</button>
    </div>
    <button type="button" class="compose-zone-more ui-press" data-zone-more :aria-expanded="p.zoneRulesOpen"
      aria-controls="subZoneRules" @click="p.zoneRulesOpen = !p.zoneRulesOpen">{{ uiText('细则') }}</button>
  </div>
</template>
