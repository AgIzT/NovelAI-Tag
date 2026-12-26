<script setup>
import CreatorAvatar from './CreatorAvatar.vue';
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
        <small>{{ creator.legacy ? '历史署名 · ' : '' }}{{ adult ? '在 NSFW 区公开 ' : '已公开 ' }}{{ creator.count }} 组作品{{ creator.likes == null ? '' : ' · 累计喜欢 ' + creator.likes }}</small>
      </div>
      <div class="hub-creator-tools">
        <button v-if="creator.other" type="button" class="hub-chip ui-press hub-cross" :class="{ 'is-to-nsfw': !adult }"
          :data-hub-zone="adult ? 'sfw' : 'nsfw'" data-keep-author>TA 在{{ adult ? '常规区' : ' NSFW 区' }}还有 {{ creator.other }} 组 →</button>
        <a v-if="creator.url" class="hub-chip ui-press" :href="creator.url" target="_blank" rel="noopener">创作者主页 ↗</a>
        <button type="button" class="hub-chip ui-press" data-hub-reset>返回全部作品</button>
      </div>
      <div class="hub-creator-views" role="group" aria-label="作者作品与返图">
        <button type="button" class="hub-chip ui-press" data-hub-received="0" :aria-pressed="!received">发布的作品</button>
        <button type="button" class="hub-chip ui-press" data-hub-received="1" :aria-pressed="received">收到的返图 {{ creator.received }}</button>
      </div>
    </template>
  </section>
</template>
