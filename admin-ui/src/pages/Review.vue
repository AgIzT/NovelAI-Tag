<script setup>
import { computed, watch, onMounted, onUnmounted } from 'vue';
import { S, D, CATS, STATUS, listItems } from '../state.js';
import { pendingSaves } from '../queue.js';
import { currentList, isFocus, cancelReject, loadList, switchTab, switchMode } from './review.js';
import Amendments from './Amendments.vue';
import ReviewStyles from './ReviewStyles.vue';
import { loadStyleCount, styleAlertCount } from './style-reviews.js';
import ReviewGrid from './ReviewGrid.vue';
import ReviewFocus from './ReviewFocus.vue';
import Icon from '../shared/Icon.vue';
import { bus } from '../bus.js';

const tabs = Object.entries(STATUS);
tabs.splice(1, 0, ['styles', '多画风'], ['amend', '修改']);
const counts = computed(() => ({ ...D.overview?.submissions.counts, amend: D.overview?.submissions.amendments || '',
  styles: styleAlertCount() || '' }));
const indicator = new AbortController();
onMounted(() => { if (S.reviewTab !== 'styles') loadStyleCount(indicator.signal); });
onUnmounted(() => indicator.abort());
const amending = computed(() => S.reviewTab === 'amend');
const comparing = computed(() => S.reviewTab === 'styles');
const focus = computed(isFocus);
const list = computed(() => amending.value ? D.amendments : currentList());
const items = computed(() => amending.value ? D.amendments.items : listItems());
const saving = computed(pendingSaves);
const total = computed(() => Math.max(items.value.length, list.value.total - list.value.ids.length + items.value.length));

watch([items, list, focus], ([rows, source, reviewing], [before, oldSource, wasReviewing]) => {
  // 前一篇回滚或重试都会移动数组下标。同一列表里，当前稿仍在就保留它的输入框。
  if (reviewing && wasReviewing && source === oldSource && before?.[S.cursor]) {
    const id = before[S.cursor].id;
    const index = rows.findIndex(item => item.id === id);
    if (index >= 0) S.cursor = index;
  }
  S.cursor = Math.max(0, Math.min(S.cursor, rows.length - 1));
  if (S.selected.size) {
    const valid = new Set(rows.filter(s => !s.mergeLocked).map(s => s.id));
    for (const id of S.selected) if (!valid.has(id)) S.selected.delete(id);
  }
}, { immediate: true });

watch(() => focus.value && items.value[S.cursor]?.id, (id, old) => {
  if (old && id !== old) { S.imgIndex = 0; cancelReject(); }
});

// 快到末尾就预取。等本地写入落地再算偏移，读取出错时留给手动重试。
watch(() => focus.value && items.value.length > 0 && S.cursor >= items.value.length - 3 &&
  list.value?.nextOffset != null && !list.value.loading && !list.value.error && !saving.value,
  ready => { if (ready) loadList({ more: true }); }, { immediate: true });
</script>

<template>
  <div class="toolbar review-toolbar">
    <div class="tabs" role="group" aria-label="审核分组">
      <button v-for="[key, label] in tabs" :key="key" class="tab" :data-rtab="key" :class="{on: key === S.reviewTab}"
              :aria-pressed="key === S.reviewTab" @click="switchTab(key)">{{ label }}<b v-if="key !== 'styles' || counts.styles"
                :class="{'style-badge': key === 'styles'}">{{ counts[key] }}</b></button>
    </div>
    <template v-if="!amending && !comparing">
      <span class="grow"></span>
      <button v-if="S.reviewTab === 'approved'" class="btn ui-press" @click="bus.go('plaza')"><Icon name="star" />精选管理</button>
      <select v-if="S.reviewTab === 'approved'" class="select" data-filter="display" aria-label="展示范围" v-model="S.filter.display" @change="switchTab(S.reviewTab)">
        <option value="">全部展示范围</option><option value="gallery">在绘集展示</option><option value="returnOnly">仅作返图</option>
      </select>
      <select class="select" data-filter="cat" aria-label="分类" v-model="S.filter.cat" @change="switchTab(S.reviewTab)">
        <option value="">全部分类</option><option v-for="cat in CATS" :key="cat">{{ cat }}</option>
      </select>
      <select class="select" data-filter="nsfw" aria-label="分级" v-model="S.filter.nsfw" @change="switchTab(S.reviewTab)">
        <option value="">全部分级</option><option value="sfw">只看全年龄</option><option value="nsfw">只看 NSFW</option>
      </select>
      <template v-if="S.reviewTab === 'pending'">
        <select class="select" data-filter="mod" aria-label="机审结论" v-model="S.filter.mod" @change="switchTab(S.reviewTab)">
          <option value="">全部机审结论</option><option value="hold">机审转人工</option><option value="approve">机审建议通过</option>
          <option value="reject">机审建议退回</option><option value="none">机审还没看</option>
        </select>
        <div class="seg">
          <button data-mode="focus" :class="{on: focus}" :aria-pressed="focus" @click="switchMode('focus')">逐篇</button>
          <button data-mode="grid" :class="{on: !focus}" :aria-pressed="!focus" @click="switchMode('grid')">列表</button>
        </div>
      </template>
    </template>
  </div>
  <div id="reviewBody">
    <ReviewStyles v-if="comparing" />
    <div v-else-if="list?.error && !list.moreError" class="card empty" role="alert">
      投稿没有读出来：{{ list.error }}
      <div class="more"><button class="btn" data-act="list-reload" @click="loadList()">重新读取</button></div>
    </div>
    <div v-else-if="!list?.loaded || (list.loading && !items.length)" class="card empty" role="status">正在读取…</div>
    <template v-else>
      <div v-if="!items.length" class="card empty">
        {{ amending ? '没有待审核的修改。' : list.nextOffset != null ? '这一页都处理完了。' :
           S.reviewTab === 'pending' ? '没有待审投稿。' : '没有' + STATUS[S.reviewTab] + '的投稿。' }}
      </div>
      <Amendments v-else-if="amending" :items="items" />
      <ReviewFocus v-else-if="focus" :key="items[S.cursor].id" :item="items[S.cursor]" :length="items.length" :total="total" />
      <ReviewGrid v-else :items="items" />
      <div v-if="list.nextOffset != null && (!focus || !items.length || list.moreError)" class="more">
        <span v-if="list.loading" class="muted" role="status">正在加载…</span>
        <template v-else>
          <span v-if="list.error" class="muted" role="alert">没有加载出来：{{ list.error }}</span>
          <button class="btn" data-act="more" :disabled="!!saving" @click="loadList({more:true})">{{ list.error ? '重试' : '加载更多' }}</button>
        </template>
      </div>
    </template>
  </div>
</template>
