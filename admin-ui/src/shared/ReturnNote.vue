<script setup>
import { computed, watch } from 'vue';
import { codexes, loadCodexes } from '../pages/entry-picker.js';

const props = defineProps({ item: { type: Object, required: true } });
const entry = computed(() => props.item.refEntry);
const sources = computed(() => props.item.returnSourceIds || []);
const book = computed(() => codexes.value?.find(one => one.id === entry.value?.codexId)?.title || entry.value?.codexId);
const pageOf = (codexId, id) => `/share/${encodeURIComponent(codexId)}/${encodeURIComponent(id)}`;
watch(entry, value => { if (value) loadCodexes(); }, { immediate: true });
</script>

<template>
  <div v-if="entry || sources.length" class="block" data-return-note>
    <div class="note accent"><b>返图</b>
      <div v-if="entry">法典词条：<a :href="pageOf(entry.codexId, entry.entryId)" target="_blank" rel="noopener">《{{ book }}》{{ entry.title || entry.entryId }} ↗</a></div>
      <div v-if="sources.length">绘集作品：<template v-for="(id, i) in sources" :key="id">{{ i ? '、' : '' }}<a :href="pageOf('community', id)" target="_blank" rel="noopener">第 {{ i + 1 }} 篇 ↗</a></template></div>
    </div>
  </div>
</template>
