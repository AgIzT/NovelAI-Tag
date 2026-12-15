<script setup>
import { computed } from 'vue';
import { STATUS, MODERATION_MODES } from '../state.js';
import { bus } from '../bus.js';
import { useOverview } from './overview.js';

const { overview: o, categories, maxCat, trend, maxLike } = useOverview();
const stats = computed(() => o.value.submissions);
const pending = computed(() => stats.value.counts.pending);
const wishes = computed(() => o.value.birthday.counts);
const top = computed(() => (o.value.likes.top || []).slice(0, 5));
</script>

<template>
  <div class="todo-grid">
    <button class="todo" :class="{ zero: !pending && !stats.amendments }" data-go="review" @click="bus.go('review')">
      <small>待审投稿</small><strong>{{ pending }}</strong>
      <span v-if="stats.hold" class="chip amber">机审转人工 {{ stats.hold }} 篇</span>
      <span v-else class="chip">没有转人工</span>
      <span v-if="stats.amendments" class="chip accent">修改待审 {{ stats.amendments }} 份</span>
    </button>
    <button class="todo" :class="{zero: !stats.aiRejectedWeek}" data-go="ai" @click="bus.go('ai')">
      <small>近 7 天 AI 退回</small><strong>{{ stats.aiRejectedWeek || 0 }}</strong>
      <span class="chip">机审：{{ MODERATION_MODES[o.moderation.mode] || o.moderation.mode }}</span>
    </button>
    <button class="todo" :class="{zero: !o.feedback.unread}" data-go="feedback" @click="bus.go('feedback')">
      <small>反馈待查看</small><strong>{{ o.feedback.unread }}</strong>
      <span class="chip">进行中共 {{ o.feedback.pending }} 条</span>
    </button>
    <button class="todo" :class="{zero: !wishes.held}" data-go="birthday" @click="bus.go('birthday')">
      <small>生日留言待你定</small><strong>{{ wishes.held }}</strong><span class="chip">待审 {{ wishes.pending }} 条</span>
    </button>
  </div>
  <div class="ov-grid">
    <section class="card">
      <div class="card-head"><h2>投稿</h2></div>
      <div class="card-body">
        <div class="stat-row">
          <div v-for="(label, key) in STATUS" :key="key" class="stat"><b>{{ stats.counts[key] || 0 }}</b><small>{{ label }}</small></div>
        </div>
        <div class="bars">
          <div v-for="[cat, n] in categories" :key="cat" class="bar">
            <span>{{ cat }}</span><span><i :style="{width: n / maxCat * 100 + '%'}"></i></span><span>{{ n }}</span>
          </div>
        </div>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>喜欢</h2><span class="grow"></span>
        <span v-if="o.likes.available" class="muted" style="font-size:13px">近 14 日新增 {{ trend.reduce((sum, day) => sum + day.adds, 0) }}</span>
      </div>
      <div class="card-body">
        <template v-if="o.likes.available">
          <div class="spark">
            <i v-for="day in trend" :key="day.date" :style="{height: day.adds / maxLike * 100 + '%'}" :title="day.date.slice(5) + ' 新增 ' + day.adds"></i>
          </div>
          <ol v-if="top.length" class="top-list">
            <li v-for="(item, index) in top" :key="index"><em>{{ index + 1 }}</em><span>{{ item.title }}</span><small class="muted">{{ item.likeCount }}</small></li>
          </ol>
          <div v-else class="empty" style="padding:20px">还没有喜欢记录。</div>
        </template>
        <div v-else class="empty" style="padding:20px">没有读到喜欢统计。</div>
      </div>
    </section>
  </div>
</template>
