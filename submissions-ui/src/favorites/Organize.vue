<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, onBeforeUpdate, onUpdated, ref } from 'vue';

const { uiText } = panelLanguage('library');
const props = defineProps({
  title: String, folders: Array, count: Number, shortcut: Boolean, busy: Boolean,
  toggle: Function, create: Function, expand: Function, close: Function, motion: Function,
});
const query = ref('');
const list = ref(null), searchField = ref(null), more = ref(null);
// 同一行尽量沿用原节点。其它标签页移除当前夹子后，不能把键盘焦点丢到弹窗外。
let focused;
onBeforeUpdate(() => {
  focused = list.value?.contains(document.activeElement) ? document.activeElement : null;
});
onUpdated(() => {
  if (!focused || document.activeElement !== document.body || list.value.closest('[hidden],[inert]')) return;
  const fallback = props.shortcut ? more.value : searchField.value;
  (focused.isConnected && !focused.disabled ? focused : fallback).focus({ preventScroll: true });
});
const rows = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  return search ? props.folders.filter(row => row.name.toLocaleLowerCase().includes(search) || row.originalName?.toLocaleLowerCase().includes(search)) : props.folders;
});
const status = row => !row.selected ? 'false' : row.selected === props.count ? 'true' : 'mixed';
const vCheck = {
  updated(node, { value, oldValue }) {
    if (value !== oldValue) props.motion(node, [{ scale: .9, opacity: .6 }, { scale: 1, opacity: 1 }], { duration: 120 });
  },
};
</script>

<template>
  <h2 class="settings-title" id="favoritesOrganizeTitle">{{ uiText('整理到收藏夹') }}</h2>
  <p id="favoritesOrganizeSubtitle" class="favorites-organize-subtitle">{{ count > 1 ? (uiText('已选') + ' ') + count + (' ' + uiText('项')) : title }}</p>
  <input id="favoritesOrganizeSearch" ref="searchField" v-model="query" class="panel-input favorites-input" type="text"
    :placeholder="uiText('搜索收藏夹')" :aria-label="uiText('搜索收藏夹')" autocomplete="off">
  <div id="favoritesOrganizeList" ref="list" class="favorites-organize-list" :aria-busy="busy || undefined">
    <button v-for="row in rows" :key="row.id" type="button" class="favorites-organize-row ui-press"
      :data-quick-pick="shortcut ? row.id : undefined" :data-folder-check="shortcut ? undefined : row.id"
      :disabled="shortcut && !!row.selected" :role="shortcut ? undefined : 'checkbox'"
      :aria-checked="shortcut ? undefined : status(row)" :aria-disabled="shortcut ? undefined : busy"
      @click="toggle(row.id, status(row) !== 'true')">
      <span v-if="!shortcut" v-check="status(row)" class="favorites-check">{{ row.selected ? row.selected === count ? '✓' : '−' : '' }}</span>
      <img v-if="row.cover" class="favorites-folder-cover" alt="" loading="lazy" decoding="async" :src="row.cover">
      <span v-else class="favorites-folder-cover is-empty">▢</span>
      <span class="favorites-folder-name">{{ row.name }}</span>
      <span v-if="!shortcut || row.selected" class="favorites-count">{{ shortcut ? uiText('已加入') : row.total }}</span>
    </button>
    <p v-if="count && !rows.length && !shortcut" class="favorites-panel-empty">
      {{ query.trim() ? uiText('没有叫「') + query.trim() + uiText('」的收藏夹') : uiText('还没有收藏夹') }}
    </p>
  </div>
  <div class="favorites-dialog-footer">
    <button id="favoritesOrganizeCreate" type="button" class="panel-action"
      @click="create(query, $event.currentTarget)">{{ uiText('＋ 新建收藏夹') }}</button>
    <button type="button" class="panel-action" @click="close">{{ uiText('完成') }}</button>
  </div>
  <button ref="more" type="button" class="favorite-pick-more ui-press" @click="expand">{{ uiText('多选 / 新建') }}</button>
</template>
