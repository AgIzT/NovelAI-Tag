<script setup>
import { panelLanguage } from './panel-language.js';
import { inject } from 'vue';
import WorkStats from './WorkStats.vue';

const { uiText } = panelLanguage('mine');
defineProps({ item: { type: Object, required: true } });
const { p, openDrawer } = inject('submissions');
</script>

<template>
  <button type="button" class="compose-owner-record msb-card ui-press" :data-ms-drawer="item.row.id"
    :class="{ 'is-selected': p.drawerId === item.row.id, 'is-flash': p.flashes.has(item.row.id) }"
    aria-controls="msbDrawerHost" :aria-expanded="p.drawerId === item.row.id"
    @click="openDrawer(item, $event.currentTarget)">
    <span class="msb-card-media">
      <img v-if="item.thumb" class="compose-owner-thumb" draggable="false" loading="lazy" decoding="async" :src="item.thumb" alt="">
      <i v-else class="compose-owner-thumb placeholder" :class="{ 'is-nsfw-veil': item.hidden }" aria-hidden="true">{{ item.hidden ? 'NSFW' : '◇' }}</i>
      <em class="msb-media-status" :class="['state-' + (item.status || 'unknown'), { 'is-published': item.readable }]">
        <i class="msb-media-dot" aria-hidden="true"></i>{{ item.label }}
      </em>
      <span v-if="(p.catalog.zoneOpen && item.row.accountOwned && item.row.nsfw) || item.imageCount > 1" class="msb-media-badges">
        <span v-if="p.catalog.zoneOpen && item.row.accountOwned && item.row.nsfw" class="msb-media-pill is-nsfw">NSFW</span>
        <span v-if="item.imageCount > 1" class="msb-media-pill">{{ item.imageCount }} {{ uiText('图') }}</span>
      </span>
    </span>
    <!-- 旧标签页可能已加载上一版弹窗样式，标题和入口仍需分列。 -->
    <span class="msb-card-title-wrap" style="display: flex; justify-content: space-between">
      <span class="msb-card-title" :title="item.title">{{ item.title }}</span>
      <span class="msb-card-hint" style="flex: none">
        {{ item.status === 'merged' || !item.known ? uiText('查看') : uiText('管理') }}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="m6 3 5 5-5 5"/></svg>
      </span>
    </span>
    <span class="msb-card-body">
      <span class="msb-card-meta" :class="item.note?.cls">{{ item.note?.text || item.meta }}</span>
      <WorkStats v-if="item.workStats" :stats="item.workStats" compact />
    </span>
  </button>
</template>
