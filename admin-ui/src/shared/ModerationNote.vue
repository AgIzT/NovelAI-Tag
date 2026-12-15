<script setup>
import { computed } from 'vue';
import { MOD, MOD_REJECT, catOf } from '../state.js';
import { when } from '../ui.js';
import { judgedBy, suggestsNsfwZone } from '../pages/parts.js';

const props = defineProps({ item: { type: Object, required: true } });
const verdict = computed(() => props.item.moderation);
const decision = computed(() => MOD[verdict.value?.decision] || ['机审结论', 'plain']);
const reasons = computed(() => Array.isArray(verdict.value?.reasons) ? verdict.value.reasons : []);
</script>

<template>
  <div v-if="!verdict?.decision" class="note plain">机审还没看这篇。</div>
  <div v-else class="note" :class="decision[1]">
    <b>{{ decision[0] }}{{ verdict.decision === 'reject' && MOD_REJECT[verdict.rejectCode] ? ' · ' + MOD_REJECT[verdict.rejectCode] : '' }}</b>
    <template v-if="reasons.length === 1">：{{ reasons[0] }}</template>
    <ul v-else-if="reasons.length"><li v-for="(reason, i) in reasons" :key="i">{{ reason }}</li></ul>
    <div v-if="verdict.suggestedCategory && verdict.suggestedCategory !== catOf(item)">建议分类：{{ verdict.suggestedCategory }}</div>
    <div v-if="item.nsfw && item.zoneMovedAt">已改投 NSFW 区 · {{ when(item.zoneMovedAt) }}</div>
    <div v-else-if="suggestsNsfwZone(item)">建议改投 NSFW 区{{ item.owner ? '' : '（游客稿只能退回）' }}</div>
    <div v-if="judgedBy(verdict)">{{ judgedBy(verdict) }}</div>
    <div v-if="verdict.rerunAt">已安排重新机审 · {{ when(verdict.rerunAt) }}</div>
    <div v-if="item.appeal?.at">机审原结论：退回{{ MOD_REJECT[item.appeal.rejectCode] ? ' · ' + MOD_REJECT[item.appeal.rejectCode] : '' }}，作者 {{ when(item.appeal.at) }} 请求人工复审</div>
  </div>
</template>
