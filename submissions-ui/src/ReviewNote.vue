<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import Action from './Action.vue';
import { AMENDMENT_STAGES, STAGE_NOTES, fieldNames, formatDate } from './model.js';

const { uiText } = panelLanguage('mine');
const props = defineProps({ item: { type: Object, required: true } });
const { p, showEntry } = inject('submissions');
const mine = computed(() => props.item.mine || {});
const am = computed(() => mine.value.amendment);
const into = computed(() => mine.value.mergedInto);
const note = computed(() => props.item.status === 'withdrawn' && mine.value.publicSyncPending
  ? uiText('撤回已受理，公开列表正在同步。') : STAGE_NOTES[props.item.status + ':' + (mine.value.stage || '')]);
const appealed = computed(() => {
  const record = props.item.status === 'approved' ? am.value : mine.value;
  return record?.stage === 'appeal' || (!record?.stage && props.item.status === 'pending') ? record?.appealedAt : null;
});
</script>

<template>
  <div v-if="item.status === 'rejected' && mine.aiRejected" class="msb-callout owner-ai-review">
    <b>{{ uiText('AI 机审未通过退回，未经人工审核') }}</b>
    <p v-if="mine.reason">{{ uiText('理由：') }}{{ mine.reason }}</p><small>{{ uiText('如果认为 AI 误判，可请求人工复审。') }}</small>
    <div class="msb-callout-actions"><Action :item="item" action="appeal" class="is-primary is-sm">{{ uiText('请求人工复审') }}</Action></div>
  </div>
  <div v-else-if="item.status === 'rejected' && mine.reason" class="msb-callout is-danger"><p>{{ uiText('理由：') }}{{ mine.reason }}</p></div>
  <div v-else-if="item.status === 'merged'" class="msb-callout">
    <p>{{ uiText('已和你的另外') }} {{ Math.max(1, (Number(into?.count) || 2) - 1) }} {{ uiText('篇合成一张套图') }}{{ into?.title ? '「' + into.title + '」' : '' }}{{ uiText('，广场上显示的是这张套图。') }}</p>
    <div v-if="into?.id && p.catalog.entries.has(String(into.id))" class="msb-callout-actions">
      <button type="button" class="ui-press msb-btn is-sm" :data-my-submission-id="into.id" @click="showEntry(String(into.id))">{{ uiText('套图详情 ↗') }}</button>
    </div>
  </div>
  <div v-else-if="item.status === 'approved' && am?.state === 'rejected'" class="msb-callout owner-revision is-rejected">
    <b>{{ am.aiRejected ? uiText('修改被 AI 机审退回，未经人工审核') : uiText('修改未通过') }}</b>
    <p v-if="am.reason">{{ uiText('理由：') }}{{ am.reason }}</p><small>{{ uiText('广场当前显示原版。') }}</small>
    <div v-if="am.aiRejected" class="msb-callout-actions"><Action :item="item" action="appeal" class="is-primary is-sm">{{ uiText('请求人工复审') }}</Action></div>
  </div>
  <div v-else-if="(item.status === 'approved' && am) || (item.status === 'pending' && appealed)"
    class="msb-callout" :class="item.status === 'approved' ? 'owner-revision' : 'is-ok'">
    <template v-if="item.status === 'approved'">
      <b>{{ uiText('修改待审核') }}{{ AMENDMENT_STAGES[am.stage] ? ' · ' + AMENDMENT_STAGES[am.stage] : '' }}</b>
      <p>{{ uiText('待审内容：') }}{{ fieldNames(am.fields) }}</p><small>{{ uiText('更新前仍展示原版。') }}</small>
    </template>
    <div v-if="appealed" class="owner-appeal-state">
      <span class="owner-appeal-done" :class="{ 'is-fresh': p.appeals.has(item.row.id) }">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.6 6.5 11.7 12.8 4.6"/></svg>{{ uiText('已请求人工复审') }}
      </span>
      <small v-if="formatDate(appealed)">{{ formatDate(appealed) }}</small>
    </div>
    <small v-if="item.status === 'pending'">{{ uiText('维护者人工复审后公开或退回。') }}</small>
  </div>
  <div v-else-if="note" class="msb-callout"><p>{{ note }}</p></div>
</template>
