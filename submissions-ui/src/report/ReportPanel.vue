<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { animateUi, cancelUiMotion } from '@site/app/ui-motion.js';
import { isFeedbackProgressClosed } from '@site/app/feedback-progress.js';
import ReportForm from './ReportForm.vue';
import ProgressCard from './ProgressCard.vue';

const props = defineProps({ session: Object, progress: Object, tr: Function });
const submitTab = ref(null);
const progressTab = ref(null);
const progressView = ref(null);
const tab = ref('submit');
const visited = ref(false);
const filter = ref('all');
const filters = { all: '全部', open: '进行中', closed: '已结案' };
const owned = shallowRef(new Set());

function readOwned() {
  owned.value = new Set(props.session.owned().map(record => record.id));
}

watch(() => props.session, session => {
  tab.value = session.tab;
  visited.value = tab.value === 'progress';
  if (visited.value) readOwned();
}, { immediate: true });

async function select(next, focus = false) {
  if (focus) (next === 'progress' ? progressTab : submitTab).value.focus({ preventScroll: true });
  if (next === tab.value) return;
  const { submitView } = props.session;
  cancelUiMotion(submitView);
  submitView.hidden = next !== 'submit';
  cancelUiMotion(progressView.value);
  tab.value = next;
  if (next === 'progress') {
    visited.value = true;
    readOwned();
    if (props.progress.phase === 'error') props.session.refresh();
  }
  await nextTick();
  const target = next === 'progress' ? progressView.value : submitView;
  if (next !== tab.value || !target?.closest('#feedbackPanel.show')) return;
  animateUi(target, [
    { opacity: 0, translate: next === 'progress' ? '8px 0' : '-8px 0' },
    { opacity: 1, translate: '0 0' },
  ]);
}

function navigate(event) {
  const { key } = event;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const other = tab.value === 'progress' ? 'submit' : 'progress';
  select(key === 'Home' ? 'submit' : key === 'End' ? 'progress' : other, true);
}

const loading = computed(() => props.progress.phase === 'loading');
const counts = computed(() => {
  const { items } = props.progress;
  const closed = items.filter(item => isFeedbackProgressClosed(item.progressStatus)).length;
  return { all: items.length, open: items.length - closed, closed };
});

// 只预取徽标。在第一次切到进度前，不排序、不创建卡片，也不读取本机记录。
const list = computed(() => {
  const mine = [];
  const other = [];
  let publicCount = 0;
  for (const item of props.progress.items) {
    const own = owned.value.has(String(item.id));
    if (own) publicCount++;
    if (filter.value !== 'all' && (filter.value === 'closed') !== isFeedbackProgressClosed(item.progressStatus)) continue;
    (own ? mine : other).push(item);
  }
  return { items: mine.concat(other), publicCount };
});
</script>

<template>
  <div class="seg-tabs feedback-tabs" role="tablist" :aria-label="tr('反馈功能')"
    :style="{ '--seg-index': tab === 'progress' ? 1 : 0 }" @keydown="navigate">
    <button id="feedbackSubmitTab" ref="submitTab" class="feedback-tab" type="button" role="tab"
      :aria-selected="tab === 'submit'" aria-controls="feedbackSubmitView" :tabindex="tab === 'submit' ? 0 : -1"
      data-feedback-tab="submit" @click="select('submit')">{{ tr('提交反馈') }}</button>
    <button id="feedbackProgressTab" ref="progressTab" class="feedback-tab" type="button" role="tab"
      :aria-selected="tab === 'progress'" aria-controls="feedbackProgressView" :tabindex="tab === 'progress' ? 0 : -1"
      data-feedback-tab="progress" :title="counts.all ? tr('已公开 {all} 条 · 已结案 {closed} 条', counts) : undefined"
      @click="select('progress')">{{ tr('处理进度') }} <span id="feedbackPublicCount" :hidden="!counts.all">{{ counts.all ? counts.closed + '/' + counts.all : '' }}</span></button>
  </div>
  <ReportForm :key="session.id" :session="session" :tr="tr" @accepted="readOwned" />
  <section id="feedbackProgressView" ref="progressView" class="feedback-tab-panel feedback-progress-view" role="tabpanel"
    aria-labelledby="feedbackProgressTab" :hidden="tab !== 'progress'">
    <div class="feedback-progress-intro">
      <div>
        <b>{{ tr('公开处理进度') }}</b>
        <span>{{ tr('这里只展示由维护者确认公开的反馈、处理进度和回复。') }}</span>
      </div>
      <button id="feedbackProgressRefresh" type="button" :aria-label="tr('刷新处理进度')" :title="tr('刷新处理进度')"
        :disabled="loading" :aria-busy="loading || undefined" @click="session.refresh"><span aria-hidden="true">↻</span></button>
    </div>
    <div class="feedback-progress-filters" role="group" :aria-label="tr('筛选处理进度')">
      <button v-for="(label, key) in filters" :key="key" type="button" :data-feedback-filter="key"
        :aria-pressed="filter === key" @click="filter = key">
        <span>{{ tr(label) }}</span><b :data-filter-count="key" :hidden="!counts.all">{{ counts[key] }}</b>
      </button>
    </div>
    <div id="feedbackPublicList" class="feedback-public-list" aria-live="polite" :aria-busy="loading || undefined">
      <div v-if="loading" class="feedback-public-state is-loading">
        <span class="ui-loader" aria-hidden="true"></span><span>{{ tr('正在加载公开处理进度…') }}</span>
      </div>
      <div v-else-if="progress.phase === 'error'" class="feedback-public-state is-error">
        <b>{{ tr('处理进度加载失败') }}</b><span>{{ tr('点「重新加载」重试。') }}</span>
        <button type="button" data-feedback-retry @click="session.refresh">{{ tr('重新加载') }}</button>
      </div>
      <template v-else-if="visited">
        <div v-if="!list.items.length" class="feedback-public-state">
          {{ tr(counts.all ? '当前筛选下没有公开反馈。' : '还没有公开反馈。由维护者确认公开后，会显示在这里。') }}
          <small v-if="owned.size">{{ tr('本设备提交过 {n} 条，其中 {m} 条已公开。', { n: owned.size, m: list.publicCount }) }}</small>
        </div>
        <template v-else>
          <div v-if="owned.size" class="feedback-public-owned-summary">{{ tr('本设备提交过 {n} 条，其中 {m} 条已公开。', { n: owned.size, m: list.publicCount }) }} {{ tr('记录仅保存在当前浏览器。') }}</div>
          <ProgressCard v-for="item in list.items" :key="item.id" :item="item" :tr="tr" :owned="owned.has(String(item.id))" />
        </template>
      </template>
    </div>
  </section>
</template>
