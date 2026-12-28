<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed } from 'vue';

const { uiText } = panelLanguage('library');
const props = defineProps({
  count: Number, folder: Boolean, busy: Boolean,
  all: Function, join: Function, move: Function, remove: Function, finish: Function,
});

const controls = computed(() => [
  { label: uiText('全选'), action: props.all },
  { label: uiText('加入收藏夹'), action: props.join, style: 'is-primary', selection: true },
  ...(props.folder ? [{ label: uiText('移出本夹'), action: props.move, selection: true }] : []),
  { label: uiText('取消收藏'), action: props.remove, style: 'is-danger', selection: true },
  { label: uiText('完成'), action: props.finish },
]);
</script>

<template>
  <strong>{{ uiText('已选') }} {{ count }} {{ uiText('项') }}</strong>
  <button v-for="item in controls" :key="item.label" type="button" class="panel-action favorites-action"
    :class="item.style" :data-fav-batch="item.label" :disabled="item.selection && !count"
    :aria-disabled="item.selection ? busy || !count : undefined"
    @click="item.action($event.currentTarget)">{{ item.label }}</button>
</template>
