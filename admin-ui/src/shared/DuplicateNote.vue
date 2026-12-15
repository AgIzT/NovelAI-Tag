<script setup>
import { computed } from 'vue';
import { D, sub, STATUS } from '../state.js';

const props = defineProps({ item: Object });
const duplicates = computed(() => (props.item.duplicateImages || []).filter(dup => dup.ids?.length));
function name(id) {
  const found = D.duplicates[id] || sub(id);
  return found ? (STATUS[found.status] || '') + '的「' + found.title + '」' : '投稿 ' + id.slice(0, 8);
}
</script>

<template>
  <div v-if="duplicates.length" class="block">
    <div class="note amber"><b>重复图</b>
      <div v-for="dup in duplicates" :key="dup.index">第 {{ dup.index + 1 }} 张和{{ dup.ids.map(name).join('、') }}是同一张图</div>
    </div>
  </div>
</template>
