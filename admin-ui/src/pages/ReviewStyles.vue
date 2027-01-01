<script setup>
import { computed } from 'vue';
import { D, S } from '../state.js';
import { byline } from '../ui.js';
import { pendingSaves } from '../queue.js';
import { loadList } from './review.js';
import { styleGroupRows, styleCount } from './style-reviews.js';
import StyleReviewCard from './StyleReviewCard.vue';

const list = computed(() => D.styles);
const saving = computed(pendingSaves);
const groups = computed(() => list.value.shown.map(g => {
  const rows = styleGroupRows(g);
  return { ...g, rows, active: styleCount(rows.filter(s => !s.returnOnly)) > 1 };
}).filter(g => g.rows.length));
const count = computed(() => list.value.groups.length - list.value.shown.length + groups.value.filter(g => g.active).length);

function interval(rows) {
  const seconds = Math.max(0, Math.round((rows.at(-1).createdAt - rows[0].createdAt) / 1000));
  if (seconds < 60) return seconds + ' 秒';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分' + (seconds % 60 ? ' ' + seconds % 60 + ' 秒' : '');
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' 小时';
  return Math.floor(seconds / 86400) + ' 天';
}
</script>

<template>
  <div class="style-review" :aria-busy="list.loading">
    <div class="toolbar style-tools">
      <h2>多画风提醒</h2>
      <b v-if="list.loaded" class="style-count" role="status">{{ count }} 组</b>
      <span class="grow"></span>
      <select class="select" aria-label="提醒分区" v-model="S.filter.nsfw" @change="loadList()">
        <option value="">全部分区</option><option value="sfw">只看全年龄</option><option value="nsfw">只看 NSFW</option>
      </select>
      <button class="btn" data-act="reload-styles" :disabled="list.loading || !!saving" @click="loadList()">刷新</button>
    </div>
    <div v-if="list.error" class="note red" role="alert">提醒读取失败，{{ list.error }}</div>
    <div v-if="!list.loaded && list.loading" class="card empty" role="status">正在读取…</div>
    <div v-else-if="list.loaded && !list.groups.length" class="card empty">暂无多画风同构图的投稿。</div>
    <div v-if="groups.length < list.shown.length" class="note amber" role="status">有作品或账号归属已变化，请刷新。</div>
    <section v-for="group in groups" :key="group.ids[0]" class="card style-pair" data-style-group="matching">
      <div class="style-heading">
        <h2>{{ byline(group.rows[0]) }}</h2>
        <span class="chip" :class="group.active ? 'amber' : 'green'">{{ group.active ? '疑似同构图' : '已调整' }}</span>
        <span v-if="group.nsfw" class="chip red">NSFW</span>
        <span class="muted">{{ group.rows.length }} 篇 · {{ styleCount(group.rows) }} 种画风 · 相隔 {{ interval(group.rows) }}</span>
      </div>
      <div class="style-set" :class="{duo: group.rows.length === 2}">
        <StyleReviewCard v-for="item in group.rows" :key="item.id" :item="item" />
      </div>
    </section>
    <div v-if="list.loaded && list.shown.length < list.groups.length" class="more">
      <button class="btn" data-act="more-styles" :disabled="list.loading || !!saving" @click="loadList({more: true})">
        {{ list.loading ? '正在读取…' : list.error ? '重试' : '加载更多' }}
      </button>
    </div>
  </div>
</template>
