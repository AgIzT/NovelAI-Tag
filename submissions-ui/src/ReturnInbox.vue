<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject, onUnmounted, ref } from 'vue';
import { markReturnsRead, returnNotices, subscribeInbox } from '@site/community/return-notices.js';
import { formatDate } from './model.js';

const { uiText } = panelLanguage('mine');
const { p, showEntry } = inject('submissions');
const expanded = ref(false);
const revision = ref(0);
const uid = computed(() => p.account.user?.uid);
const notices = computed(() => {
  void revision.value;
  const owned = new Set(p.items.filter(it => it.publicEntry).map(it => it.row.id));
  return returnNotices(p.catalog.entries, uid.value, owned);
});
const unread = computed(() => notices.value.filter(row => row.unread));
onUnmounted(subscribeInbox(() => { revision.value++; }));

function open(row, id) {
  if (p.opening || !notices.value.includes(row)) return;
  markReturnsRead(uid.value, [row]);
  void showEntry(id);
}
</script>

<template>
  <section v-if="notices.length" class="msb-returns" :aria-label="uiText('返图通知')">
    <div class="msb-returns-head">
      <button type="button" class="ui-press msb-returns-toggle" :aria-expanded="expanded"
        aria-controls="returnInboxList" @click="expanded = !expanded">
        <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l-6 6 6 6M3 11h12a5 5 0 0 1 0 10h-2"/></svg>
        {{ uiText('收到的返图 ·') }} {{ notices.length }}
        <span v-if="unread.length">{{ unread.length }} {{ uiText('未读') }}</span>
        <small>{{ expanded ? uiText('收起') : uiText('展开') }}</small>
      </button>
      <button v-if="unread.length" type="button" class="ui-press msb-returns-read"
        @click="markReturnsRead(uid, unread)">{{ uiText('全部已读') }}</button>
    </div>
    <div v-show="expanded" id="returnInboxList" class="msb-scroll">
      <article v-for="row in notices" :key="row.entry.id" :class="{ 'is-unread': row.unread }">
        <button type="button" class="ui-press msb-return-title" :disabled="Boolean(p.opening)" @click="open(row, row.entry.id)">
          <span>{{ row.entry.author || uiText('匿名用户') }} {{ uiText('分享了返图《') }}{{ row.entry.title }}》</span>
          <small>{{ formatDate(row.time) }}</small>
        </button>
        <div class="msb-return-links">{{ uiText('参考了') }}
          <button v-for="source in row.sources" :key="source.id" class="ui-press" type="button"
            :disabled="Boolean(p.opening)" @click="open(row, source.id)">《{{ source.title }}》</button>
        </div>
      </article>
      <small>{{ uiText('已读状态保存在这台设备上。仅提示投稿者主动关联的公开作品。') }}</small>
    </div>
  </section>
</template>
