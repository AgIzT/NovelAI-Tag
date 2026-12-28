<script setup>
import { panelLanguage } from './panel-language.js';
import { inject } from 'vue';

const { uiText } = panelLanguage('mine');
const { p, setFilter } = inject('submissions');
const main = { all: uiText('全部投稿'), approved: uiText('已公开'), pending: uiText('待审核'), attention: uiText('需处理') };
const other = { rejected: uiText('未通过'), archived: uiText('已下架/撤回') };
const sorts = { newest: uiText('最新投稿'), likes: uiText('最多喜欢') };
const zones = { '': uiText('全部'), sfw: uiText('常规'), nsfw: 'NSFW' };
</script>

<template>
  <div class="msb-kpi-strip" role="group" :aria-label="uiText('按状态筛选')">
    <button v-for="(label, key) in main" :key="key" type="button" class="msb-kpi"
      :class="{ 'is-danger': key === 'attention' && p.counts.attention > 0 }"
      :data-owner-filter="key === 'all' ? '' : key" :aria-pressed="(p.filter || 'all') === key"
      @click="setFilter(key === 'all' ? '' : key)">
      <span>{{ label }}</span><strong :data-kpi-count="key">{{ p.loading ? '–' : p.counts[key] }}</strong>
    </button>
  </div>
  <div class="msb-toolbar">
    <div class="msb-filters" role="group" :aria-label="uiText('更多状态与排序')">
      <button v-for="(label, key) in other" :key="key" type="button" class="ui-press msb-filter-pill"
        :data-owner-filter="key" :aria-pressed="p.filter === key" @click="setFilter(key)">
        <span>{{ label }}</span><span class="msb-filter-count" :data-kpi-count="key">{{ p.loading ? '–' : p.counts[key] }}</span>
      </button>
      <div class="msb-seg-pills" data-ms-sort-group role="group" :aria-label="uiText('排序方式')" :hidden="!p.catalog.likesEnabled">
        <button v-for="(label, key) in sorts" :key="key" type="button" class="msb-seg-btn"
          :data-ms-sort="key" :aria-pressed="p.sort === key" @click="p.sort = key">{{ label }}</button>
      </div>
    </div>
    <div class="msb-tools-right">
      <div class="msb-seg-pills" data-ms-zone-group role="group" :aria-label="uiText('按分区筛选')" :hidden="!p.catalog.zoneOpen">
        <button v-for="(label, key) in zones" :key="key" type="button" class="msb-seg-btn"
          :class="{ 'is-nsfw': key === 'nsfw' }" :data-ms-zone="key" :aria-pressed="p.zone === key" @click="p.zone = key">{{ label }}</button>
      </div>
      <div class="msb-search-wrap">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input v-model="p.query" type="search" class="msb-search-input" data-ms-search :placeholder="uiText('搜标题或分类')" :aria-label="uiText('搜索我的投稿')">
      </div>
    </div>
  </div>
</template>
