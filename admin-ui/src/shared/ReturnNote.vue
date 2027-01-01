<script setup>
import { computed, watch } from 'vue';
import { codexes, loadCodexes } from '../pages/entry-picker.js';
import { styleTarget, originalStyle } from '../pages/parts.js';

const props = defineProps({ item: { type: Object, required: true } });
const review = computed(() => props.item.moderation?.styleReview);
const entry = computed(() => styleTarget(props.item) || props.item.refEntry);
const sources = computed(() => props.item.returnSourceIds || []);
const book = computed(() => codexes.value?.find(one => one.id === entry.value?.codexId)?.title || entry.value?.codexId);
const pageOf = (codexId, id) => `/share/${encodeURIComponent(codexId)}/${encodeURIComponent(id)}`;
watch(entry, value => { if (value) loadCodexes(); }, { immediate: true });
</script>

<template>
  <div v-if="entry || sources.length" class="block" data-return-note>
    <div class="note accent">
      <div class="return-note-head">
        <b>{{ item.returnOnly ? '仅作返图' : item.refEntry || sources.length ? '返图' : '匹配到画师词典' }}</b>
        <slot />
      </div>
      <div v-if="entry">{{ item.matchedStyle || !item.refEntry ? '自动匹配' : '法典词条' }}：<a :href="pageOf(entry.codexId, entry.entryId)" target="_blank" rel="noopener">《{{ book }}》{{ entry.title || review?.refEntry?.title || entry.entryId }} ↗</a></div>
      <div v-if="originalStyle(item) && !item.returnOnly">仅用站内原配方，通过后仅作返图。</div>
      <div v-if="sources.length">绘集作品：<template v-for="(id, i) in sources" :key="id">{{ i ? '、' : '' }}<a :href="pageOf('community', id)" target="_blank" rel="noopener">第 {{ i + 1 }} 篇 ↗</a></template></div>
    </div>
  </div>
</template>
