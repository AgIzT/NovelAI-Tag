<script>
const dateFormat = new Intl.DateTimeFormat(globalThis.document?.documentElement?.lang === 'ko' ? 'ko-KR' : 'zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });

function publicDate(value) {
  const date = new Date(Number(value));
  if (!value || !Number.isFinite(date.getTime())) return { label: '暂无时间' };
  return { label: dateFormat.format(date), iso: date.toISOString() };
}
</script>

<script setup>
import { computed, ref } from 'vue';
import { feedbackProgressMeta, feedbackProgressFlow, isFeedbackProgressClosed } from '@site/app/feedback-progress.js';

const props = defineProps({ item: Object, owned: Boolean, tr: Function });
const expanded = ref(false);
const progress = computed(() => feedbackProgressMeta(props.item.progressStatus));
const flow = computed(() => feedbackProgressFlow(props.item.progressStatus));
const context = computed(() => publicFeedbackContext(props.item.context));
const updated = computed(() => {
  const { updatedAt, replyUpdatedAt, progressStatusUpdatedAt, createdAt } = props.item;
  return publicDate(updatedAt || replyUpdatedAt || progressStatusUpdatedAt || createdAt);
});

function stepClass(index) {
  const { currentIndex, done, paused } = flow.value;
  if (index < currentIndex) return 'is-done';
  if (index > currentIndex) return 'is-todo';
  return done ? 'is-done' : paused ? 'is-paused' : 'is-current';
}

function publicFeedbackContext(value) {
  const context = value && typeof value === 'object' ? value : {};
  const codex = context.codex && typeof context.codex === 'object' ? context.codex : {};
  const entry = context.entry && typeof context.entry === 'object' ? context.entry : {};
  const directory = Array.isArray(entry.path) ? entry.path.filter(Boolean).join(' › ') : '';
  return [
    codex.title || codex.id,
    entry.title || entry.id,
    directory,
  ].filter(Boolean).join(' · ');
}

function publicProgressTone(status) {
  if (status === 'completed') return 'is-completed';
  if (status === 'declined') return 'is-declined';
  if (status === 'deferred' || status === 'verifying') return 'is-paused';
  return status === 'unread' ? 'is-received' : 'is-active';
}
</script>

<template>
  <details class="feedback-public-card" :class="{ 'is-owned': owned }" @toggle="expanded = $event.currentTarget.open">
    <summary>
      <span class="feedback-public-card-top">
        <span class="feedback-public-type">{{ tr(item.typeLabel || item.type || '反馈') }}<b v-if="owned">{{ tr('本设备提交') }}</b></span>
        <span class="feedback-public-status" :class="publicProgressTone(item.progressStatus)">{{ tr(progress.label) }}</span>
      </span>
      <span class="feedback-public-description">{{ item.description || tr('无反馈内容') }}</span>
      <span class="feedback-public-card-meta">
        <span v-if="context">{{ context }}</span>
        <time :datetime="updated.iso">{{ tr('更新于') }} {{ tr(updated.label) }}</time>
      </span>
    </summary>
    <div v-if="expanded" class="feedback-public-card-body">
      <ol v-if="flow" class="feedback-flow" :aria-label="tr('处理进度')">
        <li v-for="(step, index) in flow.steps" :key="step.key" :class="stepClass(index)">
          <span class="feedback-flow-dot" aria-hidden="true"></span><span class="feedback-flow-label">{{ tr(step.label) }}</span>
        </li>
      </ol>
      <p v-if="progress.description" class="feedback-public-progress-copy">{{ tr(progress.description) }}</p>
      <div v-if="item.adminReply" class="feedback-public-reply"><b>{{ tr('维护者回复') }}</b><p>{{ item.adminReply }}</p></div>
      <div v-else-if="isFeedbackProgressClosed(item.progressStatus)" class="feedback-public-reply is-empty">
        <b>{{ tr('维护者回复') }}</b><p>{{ tr('已结案，维护者暂未留下公开说明。') }}</p>
      </div>
      <small>{{ tr('反馈提交于') }} {{ tr(publicDate(item.createdAt).label) }}</small>
    </div>
  </details>
</template>
