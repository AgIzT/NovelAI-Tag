<script setup>
import { useSearch } from '../search.js';
import { nextTick, ref } from 'vue';
import Icon from '../shared/Icon.vue';

const { query, results, selected, visible, error, busy, input, schedule, close, pick, keydown } = useSearch();
const expanded = ref(false);
function collapse() {
  expanded.value = false;
  close();
}
function focus() {
  expanded.value = true;
  nextTick(() => input.value?.focus());
}
defineExpose({ close: collapse, focus });
</script>

<template>
  <div class="search" :class="{ expanded }" @keydown.esc="!$event.isComposing && collapse()">
    <button class="tool ui-press search-toggle" aria-label="全局搜索" @click="focus"><Icon name="search" /></button>
    <Icon name="search" />
    <input ref="input" id="globalSearch" type="search" class="input" autocomplete="off" v-model="query"
           placeholder="搜索投稿、反馈、账号" aria-label="搜索投稿、反馈、账号" @focus="schedule" @keydown="keydown">
    <kbd v-if="!query">/</kbd>
    <button class="tool ui-press search-close" aria-label="关闭搜索" @click="collapse"><Icon name="close" /></button>
    <div v-if="visible" class="search-pop" id="searchPop">
      <div v-if="busy" class="none" role="status">正在搜索…</div>
      <div v-else-if="error" class="none" role="alert">搜索失败：{{ error }}</div>
      <div v-else-if="!results.length" class="none">没有匹配的投稿、反馈或账号。</div>
      <template v-for="(result, index) in results" :key="index">
        <h4 v-if="result.group !== results[index - 1]?.group">{{ result.group }}</h4>
        <button :data-sr="index" :class="{ on: index === selected }" @click="pick(index)">{{ result.label }}<small>{{ result.hint }}</small></button>
      </template>
    </div>
  </div>
</template>
