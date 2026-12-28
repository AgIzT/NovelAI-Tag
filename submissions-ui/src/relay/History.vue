<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('relay');
defineProps({ records: Array, copy: Function, restore: Function });
</script>

<template>
  <p v-if="!records.length" class="tag-relay-history-empty">{{ uiText('还没有成品记录') }}</p>
  <article v-for="record in records" :key="record.id" class="tag-relay-history-card" :data-history-id="record.id">
    <b>{{ record.label }}</b>
    <p :class="{ 'tag-relay-history-locked': record.locked }">{{ record.text }}</p>
    <div v-if="!record.locked" class="tag-relay-history-actions">
      <button type="button" @click="copy(record.id, $event.currentTarget)">{{ uiText('再次复制') }}</button>
      <button type="button" @click="restore(record.id)">{{ uiText('恢复为新方案') }}</button>
    </div>
  </article>
</template>
