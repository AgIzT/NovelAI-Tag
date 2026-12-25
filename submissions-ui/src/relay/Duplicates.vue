<script setup>
import { computed } from 'vue';

const props = defineProps({ records: Array, prefix: Boolean, explain: Function });
const total = computed(() => props.records.reduce((sum, item) => sum + item.dropped, 0));
const detail = computed(() => props.records.slice(0, 6).map(record => record.token).join('、'));
</script>

<template>
  <button v-if="total" type="button" class="tag-relay-merged ui-press" :title="detail"
    @click="explain(detail)">{{ prefix ? ' · ' : '' }}已合并 {{ total }} 条重复</button>
</template>
