<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import { usePicker, codexes, codexError, loadCodexes, readBook } from './entry-picker.js';

const value = defineModel();
const open = ref(false);
const list = ref(null);
const { codexId, query, selected, book, matches } = usePicker();
const label = computed(() => {
  if (!value.value) return '';
  const { codexId: id, title, entryId } = value.value;
  const book = codexes.value?.find(c => c.id === id)?.title || id;
  return '《' + book + '》' + (title || entryId);
});
watch(value, item => { if (item) loadCodexes(); }, { immediate: true });
function show() {
  open.value = true;
  selected.value = 0;
  loadCodexes();
  readBook();
}
function choose(entry) {
  value.value = entry ? { codexId: codexId.value, entryId: entry.id, title: entry.title } : null;
  open.value = false;
}
function keydown(event) {
  if (event.isComposing) return;
  if (event.key === 'Enter' && matches.value[selected.value]) choose(matches.value[selected.value]);
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const n = selected.value + (event.key === 'ArrowDown' ? 1 : -1);
    selected.value = Math.max(0, Math.min(matches.value.length - 1, n));
    nextTick(() => list.value?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }));
  } else return;
  event.preventDefault();
}
</script>

<template>
  <div class="field full">关联法典词条
    <div class="ref-row">
      <input class="input" readonly :value="label" placeholder="没有关联，不挂返图" aria-label="关联法典词条">
      <button class="btn sm" type="button" data-ref="open" @click="show">{{ value ? '更换' : '选择词条' }}</button>
      <button v-if="value" class="btn sm ghost" type="button" data-ref="clear" @click="choose(null)">清除</button>
    </div>
    <div v-if="open" class="entry-pick" @keydown.esc.stop.prevent="open = false">
      <template v-if="codexError">
        <p class="muted" role="alert">法典目录没有读出来：{{ codexError }}</p>
        <div><button class="btn sm" type="button" @click="loadCodexes">重新读取</button></div>
      </template>
      <p v-else-if="!codexes" class="muted" role="status">正在读取法典目录…</p>
      <template v-else>
        <div class="row">
          <select class="select" id="entryCodex" v-model="codexId" aria-label="法典">
            <option value="">选择法典</option><option v-for="item in codexes" :key="item.id" :value="item.id">{{ item.title }}</option>
          </select>
          <input class="input" id="entryQ" placeholder="搜词条标题或目录" v-model="query" autocomplete="off" :disabled="!codexId" @keydown="keydown">
        </div>
        <p v-if="!codexId" class="muted">先选法典。</p>
        <template v-else-if="book?.error">
          <p class="muted" role="alert">这部法典没有读出来：{{ book.error }}</p>
          <div><button class="btn sm" type="button" @click="readBook">重新读取</button></div>
        </template>
        <p v-else-if="!book?.list" class="muted" role="status">正在读取词条…</p>
        <div v-else-if="matches.length" ref="list" class="entry-list" role="listbox" aria-label="匹配的词条">
          <button v-for="(entry, index) in matches" :key="entry.id" type="button" role="option" :aria-selected="index === selected"
                  :class="{on: index === selected}" data-ref="choose" :data-entry="entry.id" @click="choose(entry)">
            <span>{{ entry.title }}</span><small v-if="entry.path">{{ entry.path }}</small>
          </button>
        </div>
        <p v-else class="muted">没有匹配的词条。</p>
      </template>
      <div><button class="btn sm ghost" type="button" data-ref="cancel" @click="open = false">收起</button></div>
    </div>
  </div>
</template>
