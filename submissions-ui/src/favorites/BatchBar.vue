<script setup>
import { computed } from 'vue';

const props = defineProps({
  count: Number, folder: Boolean, busy: Boolean,
  all: Function, join: Function, move: Function, remove: Function, finish: Function,
});

const controls = computed(() => [
  { label: '全选', action: props.all },
  { label: '加入收藏夹', action: props.join, style: 'is-primary', selection: true },
  ...(props.folder ? [{ label: '移出本夹', action: props.move, selection: true }] : []),
  { label: '取消收藏', action: props.remove, style: 'is-danger', selection: true },
  { label: '完成', action: props.finish },
]);
</script>

<template>
  <strong>已选 {{ count }} 项</strong>
  <button v-for="item in controls" :key="item.label" type="button" class="panel-action favorites-action"
    :class="item.style" :data-fav-batch="item.label" :disabled="item.selection && !count"
    :aria-disabled="item.selection ? busy || !count : undefined"
    @click="item.action($event.currentTarget)">{{ item.label }}</button>
</template>
