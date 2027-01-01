<script setup>
import { computed } from 'vue';
import { S } from '../state.js';
import { stage, picked, canPick } from './picks.js';
import Icon from '../shared/Icon.vue';

const props = defineProps({ item: Object, full: Boolean });
const on = computed(() => picked(props.item));
const pending = computed(() => S.picks.has(props.item.id));
const action = computed(() => pending.value ? (on.value ? '撤销加入' : '撤销移出') : (on.value ? '移出精选' : '加入精选'));
const title = computed(() => props.item.returnOnly ? '仅作返图，请先在投稿详情中改为在绘集展示' :
  canPick(props.item) ? action.value : '当前无法更改，请检查保存状态');
</script>

<template>
  <button class="pick-star ui-press" type="button" :class="{ on, pending, full }" :data-pick-star="item.id"
          :data-act="on ? 'unfeature' : 'feature'" :disabled="!canPick(item)" :title="canPick(item) && !pending ? title + '（保存后生效）' : title"
          :aria-label="title + '「' + item.title + '」'" :aria-pressed="on" @click.stop="stage(item)">
    <Icon name="star" /><span v-if="full">{{ action }}</span><kbd v-if="full">F</kbd>
  </button>
</template>
