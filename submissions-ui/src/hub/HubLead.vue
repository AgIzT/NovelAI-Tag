<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed } from 'vue';
import ActiveFilters from './ActiveFilters.vue';
import SortChips from './SortChips.vue';
import ZoneChips from './ZoneChips.vue';
import CreatorHeader from './CreatorHeader.vue';
import Spotlight from './Spotlight.vue';
import HubNotice from './HubNotice.vue';

const { uiText } = panelLanguage('hub');
const props = defineProps({ model: Object });
const summary = computed(() => {
  const { filters, modelLabel } = props.model;
  const parts = [
    uiText(filters.category),
    filters.topic && '#' + filters.topic,
    filters.tag && '#' + filters.tag,
    modelLabel,
    filters.artist,
    filters.params && uiText('含参数'),
  ].filter(Boolean);
  if (!parts.length) return '';
  return parts.length === 1 ? parts[0] : parts[0] + ' +' + (parts.length - 1);
});
</script>

<template>
  <div class="hub-mobile-controls">
    <div id="communityMobileSort">
      <template v-if="model.zones">
        <ZoneChips :zones="model.zones" mobile />
        <i class="hub-mobile-sep" aria-hidden="true"></i>
      </template>
      <SortChips :choices="model.sorts" :selected="model.filters.sort" />
    </div>
  </div>
  <div id="communityMobileSubbar" class="hub-mobile-subbar">
    <div class="hub-mobile-meta">
      <span id="communityMobileCount" class="hub-mobile-count">{{ uiText('共') }} <b>{{ model.count }}</b> {{ model.zone === 'nsfw' ? uiText('组 NSFW') : uiText('组') }}</span>
      <button type="button" class="hub-chip ui-press hub-drawer-btn" :class="{ 'is-filtered': summary }"
        data-hub-drawer aria-controls="communityHubNav" :aria-expanded="model.drawerOpen">
        <svg class="hub-drawer-ico" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 6h16M7 12h10M10 18h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
        </svg>
        <span data-hub-drawer-label>{{ summary || uiText('分类 · 筛选') }}</span>
      </button>
      <button type="button" class="hub-chip ui-press hub-mobile-clear" data-hub-reset
        :hidden="!model.labels.length && !model.filters.author">{{ uiText('清除') }}</button>
    </div>
    <!-- 仅作停靠点。和桌面结果栏使用同一个原生投稿入口。 -->
    <span id="communityMobileSubmitHost" class="hub-mobile-submit-host"></span>
  </div>
  <CreatorHeader :creator="model.creator" :received="model.filters.received" :adult="model.zone === 'nsfw'" />
  <section class="hub-topic" :hidden="!model.campaign">
    <template v-if="model.campaign">
      <div class="hub-topic-copy">
        <strong class="hub-topic-pill">{{ uiText('#本期征集') }}{{ model.topic === model.campaign.title ? '' : ' · #' + model.topic }}</strong>
        <b>{{ model.campaign.title }}</b><small>{{ uiText('已有') }} {{ model.campaign.count }} {{ uiText('组作品参与') }}</small>
      </div>
      <div class="hub-topic-tools">
        <button type="button" class="hub-chip ui-press" data-hub-filter="topic" :data-value="model.topic"
          :aria-pressed="model.filters.topic === model.topic">{{ uiText('只看本期作品') }}</button>
        <button type="button" class="hub-primary ui-press" data-hub-join>{{ uiText('＋ 参与本期投稿') }}</button>
      </div>
    </template>
  </section>
  <Spotlight :item="model.spotlight" :adult="model.zone === 'nsfw'" />
  <div class="hub-active" :hidden="!model.showFilters">
    <ActiveFilters v-if="model.showFilters" :labels="model.labels" />
  </div>
  <HubNotice :notice="model.notice" />
</template>
