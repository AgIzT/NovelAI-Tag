<script setup>
import { computed, ref } from 'vue';
import { S, STATUS, MODERATION_MODES, cover } from '../state.js';
import { bus } from '../bus.js';
import { useOverview } from './overview.js';
import { openReviewTab } from './review.js';
import Icon from '../shared/Icon.vue';
import Photo from '../shared/Photo.vue';
import PickButton from './PickButton.vue';
import PickPreview from './PickPreview.vue';

const { overview: o, categories, maxCat, trend, maxLike, recent, readLatest, loading, error } = useOverview();
const stats = computed(() => o.value.submissions);
const wishes = computed(() => o.value.birthday.counts);
const top = computed(() => (o.value.likes.top || []).slice(0, 5));
const preview = ref('');
const tasks = computed(() => [
  ['review', '待审投稿', stats.value.counts.pending, '转人工 ' + stats.value.hold + ' · 修改待审 ' + stats.value.amendments],
  ['ai', '近 7 天机审退回', stats.value.aiRejectedWeek || 0, '机审 · ' + (MODERATION_MODES[o.value.moderation.mode] || o.value.moderation.mode)],
  ['feedback', '未读反馈', o.value.feedback.unread, '进行中 ' + o.value.feedback.pending + ' 条'],
  ['birthday', '留言待你定', wishes.value.held, '待审 ' + wishes.value.pending + ' 条'],
]);

function openTask(key) {
  if (key === 'review') return openReviewTab(!stats.value.counts.pending && stats.value.amendments ? 'amend' : 'pending');
  if (key === 'birthday') S.wishTab = wishes.value.held ? 'held' : 'pending';
  if (key === 'ai') { S.aiView = 'reject'; S.aiRange = 'week'; }
  if (key === 'feedback') S.fbTab = 'pending';
  bus.go(key);
}
function browse() {
  Object.assign(S.plaza, { q: '', category: '', nsfw: '', sort: 'published', flag: '', offset: 0 });
  bus.go('plaza');
}
</script>

<template>
  <div class="todo-grid">
    <button v-for="[key, label, n, detail] in tasks" :key="key" class="todo ui-press" :class="{zero:!n}" :data-go="key" @click="openTask(key)">
      <span class="todo-label"><Icon :name="key" />{{ label }}<Icon name="arrow" /></span>
      <strong>{{ n }}</strong>
      <small>{{ detail }}</small>
    </button>
  </div>
  <div class="ov-grid">
    <section class="card ov-recent">
      <div class="card-head">
        <h2>最新公开</h2><span class="muted">常规区</span><span class="grow"></span>
        <button class="btn sm ui-press" data-go="plaza" @click="browse"><Icon name="star" />挑选精选<Icon name="arrow" /></button>
      </div>
      <div v-if="error" role="alert" class="empty">没有读到最新投稿。<button class="btn sm ui-press" @click="readLatest">重试</button></div>
      <div v-else-if="loading" class="empty" role="status">正在读取…</div>
      <div v-else-if="!recent.length" class="empty">常规区还没有已公开的作品。</div>
      <div v-else class="card-body ov-art">
        <article v-for="s in recent" :key="s.id" class="artwork">
          <div class="art-cover">
            <button class="art-open" :aria-label="'预览「' + s.title + '」'" @click="preview = s.id"><Photo :image="cover(s)" /></button>
            <PickButton :item="s" />
            <span v-if="S.picks.has(s.id)" class="art-change">{{ S.picks.get(s.id).featured ? '待加入' : '待移出' }}</span>
          </div>
          <button class="art-title" :title="s.title" @click="preview = s.id">{{ s.title }}</button>
        </article>
      </div>
      <PickPreview v-if="preview" :ids="recent.map(s => s.id)" :start="preview" @close="preview = ''" />
    </section>
    <section class="card ov-likes">
      <div class="card-head">
        <h2>喜欢趋势</h2><span class="grow"></span>
        <span v-if="o.likes.available" class="muted">近 14 天新增 {{ trend.reduce((sum, day) => sum + day.adds, 0) }}</span>
      </div>
      <div class="card-body">
        <template v-if="o.likes.available">
          <div class="spark">
            <i v-for="day in trend" :key="day.date" :style="{height: day.adds / maxLike * 100 + '%'}" :title="day.date.slice(5) + ' 新增 ' + day.adds"></i>
          </div>
          <h3>累计喜欢排行</h3>
          <ol v-if="top.length" class="top-list">
            <li v-for="(item, index) in top" :key="item.id">
              <button @click="bus.openSub(item.id)"><em>{{ index + 1 }}</em><span>{{ item.title }}</span><Icon name="heart" />{{ item.likeCount }}</button>
            </li>
          </ol>
          <div v-else class="empty">还没有喜欢记录。</div>
        </template>
        <div v-else class="empty">没有读到喜欢统计。</div>
      </div>
    </section>
    <section class="card ov-stats">
      <div class="card-head"><h2>投稿概况</h2><span class="grow"></span><span class="muted">共 {{ stats.total }} 篇 · {{ stats.images }} 张图片</span></div>
      <div class="card-body">
        <div class="stat-row">
          <button v-for="(label, key) in STATUS" :key="key" class="stat ui-press" @click="openReviewTab(key)"><b>{{ stats.counts[key] || 0 }}</b><small>{{ label }}</small></button>
        </div>
        <h3>公开作品分类</h3>
        <div class="bars">
          <div v-for="[cat, n] in categories" :key="cat" class="bar">
            <span>{{ cat }}</span><span><i :style="{width: n / maxCat * 100 + '%'}"></i></span><span>{{ n }}</span>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
