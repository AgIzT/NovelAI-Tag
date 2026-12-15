<script setup>
import { useSearch } from '../search.js';

const { query, results, selected, visible, error, busy, input, schedule, close, pick, keydown } = useSearch();
defineExpose({ close, focus: () => input.value?.focus() });
</script>

<template>
  <div class="search">
    <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>
    <input ref="input" id="globalSearch" type="search" class="input" autocomplete="off" v-model="query"
           placeholder="搜索投稿、反馈、账号" aria-label="搜索投稿、反馈、账号" @focus="schedule" @keydown="keydown">
    <kbd>/</kbd>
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
