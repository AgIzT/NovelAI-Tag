<script setup>
import { computed } from 'vue';
import { S, D, MODERATION_MODES, sub, cover } from '../state.js';
import { when, byline } from '../ui.js';
import { pendingSaves } from '../queue.js';
import { VIEWS, RANGES, EMPTY, current, load, verdict, stateOf, quick, act } from './ai-results.js';
import * as drawer from './drawer.js';
import { isReturn } from './parts.js';
import { bus } from '../bus.js';
import Photo from '../shared/Photo.vue';

const list = computed(current);
const mode = computed(() => D.overview?.moderation?.mode);
const rows = computed(() => (list.value?.ids || []).map(sub).filter(Boolean)
  .map(item => ({ item, note: verdict(item), status: stateOf(item), actions: quick(item) })));
</script>

<template>
  <div v-if="mode && mode !== 'enforce'" class="note plain ai-mode">机审现在是「{{ MODERATION_MODES[mode] || mode }}」：AI 不会自己通过或退回，这里只有以前的结论。</div>
  <div class="toolbar">
    <div class="tabs">
      <button class="tab" v-for="[key, label] in VIEWS" :key="key" :data-ai-view="key" :class="{on: S.aiView === key}"
              :aria-pressed="S.aiView === key" @click="S.aiView = key; load()">{{ label }}<b>{{ list?.counts?.[key] }}</b></button>
    </div>
    <span class="grow"></span>
    <div class="seg">
      <button v-for="[key, label] in RANGES" :key="key" :data-ai-range="key" :class="{on: S.aiRange === key}"
              :aria-pressed="S.aiRange === key" @click="S.aiRange = key; load()">{{ label }}</button>
    </div>
  </div>
  <div v-if="list?.error" class="card empty" role="alert">没有读到机审结果：{{ list.error }}
    <div class="more"><button class="btn" @click="load()">重新读取</button></div>
  </div>
  <div v-else-if="!list?.loaded" class="card empty" role="status">正在读取…</div>
  <div v-else-if="!rows.length" class="card empty">{{ EMPTY[S.aiView] }}</div>
  <template v-else>
    <div class="ai-list">
      <div v-for="{item: s, note, status, actions} in rows" :key="s.id" class="ai-row" :data-ai-open="s.id" role="button" tabindex="0"
           @click="drawer.open(s.id)" @keydown.enter.self.prevent="drawer.open(s.id)" @keydown.space.self.prevent="drawer.open(s.id)">
        <div class="ai-thumb"><Photo :image="cover(s)" /></div>
        <div class="ai-main">
          <div class="ai-head"><b>{{ s.title }}</b><small>{{ byline(s) }} · 机审 {{ when(s.moderation?.checkedAt || s.zoneMovedAt || s.updatedAt) }}</small></div>
          <div class="note ai-verdict" :class="note.tone">
            <b>{{ note.head }}</b><template v-if="note.reasons.length === 1">：{{ note.reasons[0] }}</template>
            <ul v-else-if="note.reasons.length"><li v-for="(reason, i) in note.reasons" :key="i">{{ reason }}</li></ul>
            <div v-for="line in note.extra" :key="line">{{ line }}</div>
          </div>
          <div class="chips">
            <span class="chip" :class="status[1]">{{ status[0] }}</span>
            <span v-if="isReturn(s)" class="chip accent">返图</span>
            <span v-if="s.nsfw" class="chip red">NSFW</span><span v-if="!s.owner" class="chip">未关联账号</span>
          </div>
        </div>
        <div class="ai-act">
          <button v-if="s.status==='approved' && !s.withdrawnAt" class="btn sm" @click.stop="bus.go('translations',{id:s.id,image:s.coverIndex||0})">译文</button>
          <button v-for="[key, label] in actions" :key="key" class="btn sm" :class="{danger: key === 'reject'}" :data-ai-act="key" :data-id="s.id"
                  @click.stop="act(key, s.id)">{{ label }}</button>
        </div>
      </div>
    </div>
    <div v-if="list.nextOffset != null" class="more">
      <span v-if="list.loading" class="muted" role="status">正在加载…</span>
      <button v-else class="btn" data-ai-more :disabled="pendingSaves() > 0" @click="load(true)">加载更多（还有 {{ list.total - rows.length }} 篇）</button>
    </div>
  </template>
</template>
