<script setup>
import { panelLanguage } from '../panel-language.js';
import CreatorAvatar from './CreatorAvatar.vue';

const { uiText } = panelLanguage('hub');
defineProps({ creator: Object, received: Boolean, adult: Boolean });
</script>

<template>
  <section class="hub-creator" :hidden="!creator">
    <template v-if="creator">
      <CreatorAvatar class="hub-avatar" :avatar="creator.avatar" />
      <div>
        <div class="hub-creator-head">
          <h2>{{ creator.name }}</h2>
          <span v-if="creator.uid" class="hub-creator-uid">#{{ creator.uid }}</span>
        </div>
        <small>{{ creator.legacy ? (uiText('历史署名 ·') + ' ') : '' }}{{ adult ? (uiText('在 NSFW 区公开') + ' ') : (uiText('已公开') + ' ') }}{{ creator.count }} {{ uiText('组作品') }}{{ creator.likes == null ? '' : (' ' + uiText('· 累计喜欢') + ' ') + creator.likes }}</small>
      </div>
      <div class="hub-creator-tools">
        <button v-if="creator.other" type="button" class="hub-chip ui-press hub-cross" :class="{ 'is-to-nsfw': !adult }"
          :data-hub-zone="adult ? 'sfw' : 'nsfw'" data-keep-author>{{ uiText('TA 在') }}{{ adult ? uiText('常规区') : (' ' + uiText('NSFW 区')) }}{{ uiText('还有') }} {{ creator.other }} {{ uiText('组 →') }}</button>
        <a v-if="creator.url" class="hub-chip ui-press" :href="creator.url" target="_blank" rel="noopener">{{ uiText('创作者主页 ↗') }}</a>
        <button type="button" class="hub-chip ui-press" data-hub-reset>{{ uiText('返回全部作品') }}</button>
      </div>
      <div class="hub-creator-views" role="group" :aria-label="uiText('作者作品与返图')">
        <button type="button" class="hub-chip ui-press" data-hub-received="0" :aria-pressed="!received">{{ uiText('发布的作品') }}</button>
        <button type="button" class="hub-chip ui-press" data-hub-received="1" :aria-pressed="received">{{ uiText('收到的返图') }} {{ creator.received }}</button>
      </div>
    </template>
  </section>
</template>
