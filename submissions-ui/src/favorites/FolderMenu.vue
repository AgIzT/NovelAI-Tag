<script setup>
import { panelLanguage } from '../panel-language.js';
import { ref } from 'vue';

const { uiText } = panelLanguage('library');
defineProps({ choose: Function });
const items = ref([]);
const commands = [
  { mode: 'rename', label: uiText('重命名收藏夹') },
  { mode: 'delete', label: uiText('删除收藏夹') },
];

function navigate(event, index) {
  if (event.isComposing || event.keyCode === 229) return;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const length = commands.length;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + length) % length;
  items.value[next]?.focus({ preventScroll: true });
}
</script>

<template>
  <button v-for="(item, i) in commands" :key="item.mode" ref="items" role="menuitem" type="button"
    class="more-item favorites-menu-item" :class="{ 'is-danger': item.mode === 'delete' }"
    @keydown="navigate($event, i)" @click="choose(item.mode)">
    <span><b>{{ item.label }}</b></span>
  </button>
</template>
