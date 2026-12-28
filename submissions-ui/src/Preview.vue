<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import { formatDate } from './model.js';
import ReviewNote from './ReviewNote.vue';
import WorkStats from './WorkStats.vue';

const { uiText } = panelLanguage('mine');
const props = defineProps({ item: { type: Object, required: true } });
const { p, showEntry } = inject('submissions');
const draft = computed(() => {
  if (props.item.hidden || (p.preview?.nsfw && !p.catalog.nsfwVisible)) return null;
  return props.item.status === p.preview?.status ? p.preview : null;
});
const entry = computed(() => props.item.publicEntry);
const images = computed(() => {
  if (props.item.hidden) return [];
  if (entry.value?.images?.length) return entry.value.images.map(img => img.path || img.thumb || img.image || img.file).filter(Boolean);
  return draft.value?.images?.filter(Boolean) || [];
});
const index = computed(() => Math.max(0, Math.min(p.previewIndex, images.value.length - 1)));
const hero = computed(() => images.value[index.value] || props.item.thumb);
const chips = computed(() => {
  const { row, category, readable, likeCount, mine } = props.item;
  const zone = p.catalog.zoneOpen && row.accountOwned ? (row.nsfw ? (row.zoneMovedAt ? uiText('已改投到 NSFW 区') : uiText('NSFW 区')) : uiText('常规区')) : '';
  const byline = { account: uiText('账号署名'), anonymous: uiText('匿名署名'), custom: uiText('原投稿署名'), unavailable: uiText('署名暂时无法确认') }[mine?.publicByline];
  return [category, zone, byline || (mine?.anonymous ? uiText('匿名署名') : (row.accountOwned ? uiText('账号署名') : uiText('仅本机凭据'))),
    formatDate(row.createdAt), readable && p.catalog.likesEnabled ? '♡ ' + likeCount : ''].filter(Boolean);
});
const tags = computed(() => entry.value?.communityTags || draft.value?.fields?.tags || []);
const comment = computed(() => entry.value?.note ?? draft.value?.fields?.comment ?? props.item.mine?.comment ?? '');
const selected = computed(() => entry.value?.images?.[index.value] || draft.value?.artworks?.[index.value]);
const prompt = computed(() => selected.value?.rawTag ?? selected.value?.prompt ?? entry.value?.tags ?? draft.value?.prompt);
const negative = computed(() => selected.value?.negative ?? entry.value?.negative ?? draft.value?.negative);
const characters = computed(() => selected.value?.characterPrompts?.length ?? entry.value?.characterPrompts?.length ?? draft.value?.characters);
</script>

<template>
  <div class="msb-hero">
    <div class="msb-hero-thumb">
      <img v-if="hero" :src="hero" alt="">
      <div v-else class="placeholder" :class="{ 'is-nsfw-veil': item.hidden }">{{ item.hidden ? 'NSFW' : '◇' }}</div>
    </div>
    <div class="msb-hero-copy">
      <div class="msb-hero-title">
        <h4>{{ item.title }}</h4><em class="msb-badge" :class="'state-' + (item.status || 'unknown')">{{ item.label }}</em>
      </div>
      <div class="msb-meta-pills">
        <span v-for="(text, i) in chips" :key="i" class="msb-meta-chip" :class="{ 'is-nsfw': text.includes('NSFW') }">{{ text }}</span>
        <span v-if="item.imageCount > 1" class="msb-meta-chip">{{ item.imageCount }} {{ uiText('张图') }}</span>
        <button v-if="item.readable" type="button" class="ui-press msb-btn is-sm" :data-my-submission-id="item.row.id"
          :aria-busy="p.opening === item.row.id" @click="showEntry(item.row.id)">{{ uiText('词条详情 ↗') }}</button>
      </div>
      <div v-if="images.length > 1" class="msb-filmstrip" role="group" :aria-label="uiText('切换例图预览')">
        <button v-for="(src, i) in images" :key="i" type="button" class="msb-film-btn ui-press"
          :data-ms-preview-idx="i" :aria-pressed="i === index" :aria-label="(uiText('预览第') + ' ') + (i + 1) + (' ' + uiText('张'))" @click="p.previewIndex = i">
          <img :src="src" alt="" loading="lazy">
        </button>
      </div>
    </div>
  </div>
  <ReviewNote :item="item" />
  <div v-if="item.workStats" class="msb-work-activity">
    <WorkStats :stats="item.workStats" />
    <p>{{ uiText('从统计启用起累计，含本人操作。打开详情计一次查看，套图翻页不重复计。复制只计成功次数。') }}{{ item.status === 'merged' ? uiText('合并后的数据计入套图。') : '' }}</p>
  </div>
  <div v-if="tags.length || comment" class="msb-info-block">
    <h5>{{ uiText('话题标签与创作说明') }}</h5>
    <div v-if="tags.length" class="msb-tags"><span v-for="(tag, i) in tags" :key="i" class="msb-tag">#{{ tag }}</span></div>
    <p v-if="comment" class="msb-comment">{{ comment }}</p>
  </div>
  <div v-if="prompt" class="msb-info-block">
    <h5>{{ uiText('正向提示词') }}{{ characters ? (uiText('（另含') + ' ') + characters + (' ' + uiText('组角色提示词）')) : '' }}</h5>
    <pre class="msb-prompt-pre">{{ prompt }}</pre>
    <template v-if="negative"><h5>{{ uiText('负面提示词') }}</h5><pre class="msb-prompt-pre">{{ negative }}</pre></template>
  </div>
</template>
