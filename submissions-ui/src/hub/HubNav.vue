<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed } from 'vue';
import SortChips from './SortChips.vue';
import ZoneChips from './ZoneChips.vue';

const { uiText } = panelLanguage('hub');
const props = defineProps({ model: Object });
const groups = computed(() => {
  const { facets, topic, filters } = props.model;
  const tags = facets.tags.map(value => ({ value, label: '#' + value }));
  if (filters.tag && !facets.tags.includes(filters.tag)) tags.unshift({ value: filters.tag, label: '#' + filters.tag });
  if (topic) tags.unshift({ filter: 'topic', value: topic, label: uiText('本期 · #') + topic });
  return [
    { key: 'model', title: uiText('模型'), items: facets.models },
    { key: 'tag', title: uiText('话题标签'), items: tags },
    { key: 'artist', title: uiText('常见画师'), items: facets.artists },
    { key: 'author', title: uiText('活跃创作者'), items: facets.authors },
  ].filter(group => group.items.length);
});
</script>

<template>
  <header class="hub-nav-head">
    <h2>{{ uiText('社区绘集') }}</h2>
    <small v-if="model.notice?.kind === 'unavailable'" class="is-unavailable">{{ uiText('暂不可用') }}</small>
    <small v-else-if="model.notice?.kind === 'partial'" class="is-partial">{{ uiText('部分可用') }}</small>
    <small v-else-if="model.zones" class="hub-zone-name">{{ model.zones.current === 'nsfw' ? uiText('NSFW 区') : uiText('常规区') }}</small>
  </header>
  <div class="hub-nav-body">
    <section v-if="model.zones" class="hub-facet hub-facet-sort hub-zone-facet">
      <h3>{{ uiText('分区') }}</h3><div><ZoneChips :zones="model.zones" /></div>
    </section>
    <section class="hub-facet hub-facet-sort">
      <h3>{{ uiText('流式排序') }}</h3><div><SortChips :choices="model.sorts" :selected="model.filters.sort" /></div>
    </section>
    <label class="hub-params set-row" :title="uiText('仅显示含原图生成参数的作品（含重绘、放大），可与其他筛选组合')">
      <span aria-hidden="true">✦</span>{{ uiText('仅看含原图参数') }}<span class="switch live">
        <input type="checkbox" role="switch" data-hub-filter="params" :checked="model.filters.params"><i></i>
      </span>
    </label>
    <section class="hub-facet hub-facet-categories">
      <h3>{{ uiText('内容分类') }}</h3>
      <div>
        <div id="hubCategoryTree" class="tree-item">
          <div class="hub-category-root">
            <button type="button" class="tw-arrow" data-hub-expand aria-controls="hubCategoryChildren">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <button type="button" class="hub-category ui-press" data-hub-filter="category" data-value="" :aria-pressed="!model.filters.category">
              <span class="tw-name">{{ uiText('全部') }}</span><em>{{ model.total }}</em>
            </button>
          </div>
          <div id="hubCategoryChildren" class="tree-children">
            <button v-for="row in model.facets.categories" :key="row.value" type="button" class="hub-category ui-press"
              data-hub-filter="category" :data-value="row.value" :aria-pressed="model.filters.category === row.value">
              <span class="tw-name">{{ uiText(row.value) }}</span><em>{{ row.count }}</em>
            </button>
          </div>
        </div>
      </div>
    </section>
    <section v-for="group in groups" :key="group.key" class="hub-facet hub-facet-tags">
      <h3>{{ group.title }}</h3>
      <div>
        <button v-for="item in group.items" :key="(item.filter || group.key) + ':' + item.value" type="button"
          class="hub-chip ui-press" :data-hub-filter="item.filter || group.key" :data-value="item.value"
          :aria-pressed="model.filters[item.filter || group.key] === item.value">
          <template v-if="item.note"><span>{{ item.label }}</span> <small>{{ uiText(item.note) }}</small></template>
          <template v-else>{{ item.label }}</template>
        </button>
      </div>
    </section>
  </div>
  <footer class="hub-nav-foot">
    <button type="button" class="hub-mine ui-press" data-my-submissions-open><span>{{ uiText('我的投稿') }}</span><span class="hub-mine-arrow" aria-hidden="true">↗</span></button>
  </footer>
</template>
