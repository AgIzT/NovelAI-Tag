<script setup>
import { panelLanguage } from '../panel-language.js';
import CreatorAvatar from './CreatorAvatar.vue';

const { uiText } = panelLanguage('hub');
defineProps({ item: Object, adult: Boolean });
</script>

<template>
  <article class="hub-spotlight" :hidden="!item">
    <template v-if="item">
      <button type="button" class="hub-spot-image" :data-hub-open="item.id">
        <img v-if="item.cover" :src="item.cover" :alt="item.title"><b>{{ uiText('精选') }}</b>
      </button>
      <div class="hub-spot-copy">
        <small>
          <strong><span lang="en" class="hub-spot-en">TODAY · COMMUNITY PICK · </span>{{ adult ? uiText('今日 NSFW 精选') : uiText('今日共创精选') }}</strong>
          <span v-for="(feature, index) in item.features" :key="index">{{ feature }}</span>
        </small>
        <h2>{{ item.title }}</h2>
        <p v-if="item.tags"><span>{{ item.tags }}</span></p>
        <footer>
          <div class="hub-spot-author">
            <button v-if="item.author && item.authorKey" type="button" class="hub-author-chip ui-press"
              data-hub-filter="author" :data-value="item.authorKey">
              <CreatorAvatar class="hub-chip-avatar" :avatar="item.avatar" /><span>{{ item.author }}</span>
            </button>
            <span v-else>{{ uiText('匿名投稿') }}</span>
            <a v-if="item.url" :href="item.url" target="_blank" rel="noopener">{{ uiText('主页 ↗') }}</a>
          </div>
          <div class="hub-spot-tools">
            <button v-if="item.tags" type="button" class="hub-chip ui-press" :data-hub-copy="item.id">{{ uiText('复制提示词') }}</button>
            <button type="button" class="hub-primary ui-press" :data-hub-open="item.id">{{ item.verified ? uiText('拆解与原图') : uiText('查看详情') }}</button>
          </div>
        </footer>
      </div>
    </template>
  </article>
</template>
