<script setup>
import { panelLanguage } from '../panel-language.js';
import { ref } from 'vue';
import { removeBlockedWord, restoreContentEntry } from '@site/app/content-blocking.js';

const { uiText } = panelLanguage('blocking');
const props = defineProps({ words: Boolean, rows: Array, more: Boolean, showError: Function });
const emit = defineEmits(['more']);
const pending = ref(new Set());

async function remove(key, button) {
  // 等待跨页写锁时保留焦点，成功后交给相邻行。原生 disabled 会让浏览器提前失焦。
  if (pending.value.has(key) || button.closest('[inert]')) return;
  pending.value.add(key);
  try {
    props.showError(await (props.words ? removeBlockedWord(key) : restoreContentEntry(key)));
  } finally {
    pending.value.delete(key);
  }
}
</script>

<template>
  <ul v-if="words" id="blockingWordList" class="blocking-word-list" :aria-label="uiText('已屏蔽的词')">
    <li v-for="word in rows" :key="word">
      <span>{{ word }}</span>
      <button type="button" :data-remove-word="word" :aria-label="(uiText('取消屏蔽') + ' ') + word"
        :aria-disabled="pending.has(word) || undefined" @click="remove(word, $event.currentTarget)">×</button>
    </li>
  </ul>
  <ul v-else id="blockingEntryList" class="blocking-entry-list" :aria-label="uiText('单独隐藏的卡片')">
    <li v-for="(item, index) in rows" :key="item.key" :class="{ 'is-last': index === rows.length - 1 }">
      <div><b>{{ item.title }}</b><span>{{ item.subtitle }}</span></div>
      <button type="button" class="panel-action is-sm" :data-restore-entry="item.key"
        :aria-label="(uiText('恢复') + ' ') + item.title" :aria-disabled="pending.has(item.key) || undefined"
        @click="remove(item.key, $event.currentTarget)">{{ uiText('恢复') }}</button>
    </li>
  </ul>
  <p v-if="words" id="blockingWordsEmpty" class="blocking-empty" :hidden="rows.length > 0">{{ uiText('还没有屏蔽词') }}</p>
  <template v-else>
    <p id="blockingEntriesEmpty" class="blocking-empty" :hidden="rows.length > 0">{{ uiText('点卡片上的「不想看」，就能在这里管理。') }}</p>
    <button id="blockingMoreEntries" class="panel-action is-sm" type="button" :hidden="!more" @click="emit('more')">{{ uiText('显示更多') }}</button>
  </template>
</template>
