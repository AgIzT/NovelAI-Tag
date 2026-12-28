<script setup>
import { panelLanguage } from '../panel-language.js';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const { uiText } = panelLanguage('library');
const props = defineProps({
  item: Object, nextImage: String, folders: Array, remaining: Number, total: Number,
  steps: Number, skipped: Number, busy: Boolean, status: String, motion: Function,
  assign: Function, close: Function, again: Function, undo: Function, skip: Function, more: Function,
});
const preview = ref(null);
const failed = ref(false);
const digit = i => i < 10 ? String((i + 1) % 10) : undefined;
const preload = new Image();
preload.fetchPriority = 'low';
watch(() => props.nextImage, url => {
  if (url) preload.src = url;
  else preload.removeAttribute('src');
}, { immediate: true, flush: 'sync' });
onBeforeUnmount(() => preload.removeAttribute('src'));

function enter() {
  if (props.item) props.motion(preview.value, [
    { opacity: .35, translate: '8px 0' }, { opacity: 1, translate: '0 0' },
  ], { duration: 160 });
}
onMounted(enter);
watch([() => props.item?.key, () => props.item?.image], () => {
  failed.value = false;
  enter();
}, { flush: 'sync' });
function fallback(event) {
  if (event.target.parentNode === preview.value) failed.value = true;
}
</script>

<template>
  <header class="fq-head">
    <h2 class="settings-title" id="favoritesQuickTitle">{{ uiText('快速整理') }}</h2>
    <span class="fq-remaining">{{ uiText('剩余') }} {{ remaining }} {{ uiText('项') }}</span>
    <span class="fq-status" role="status">{{ status }}</span>
    <button class="bar-btn fq-close" type="button" @click="close">{{ uiText('退出') }}</button>
  </header>
  <div class="fq-progress"><i :style="{ transform: 'scaleX(' + (1 - remaining / total) + ')' }"></i></div>
  <div class="fq-stage">
    <div class="fq-preview" ref="preview">
      <img v-if="item?.image && !failed" :key="item.key" :src="item.image" :alt="item.title" @error="fallback">
      <p v-else-if="item" :key="item.key">{{ item.prompt() || item.title }}</p>
    </div>
    <div class="fq-finished" :hidden="!!remaining">
      <strong>{{ uiText('本轮整理完成') }}</strong><span>{{ uiText('已归类') }} {{ steps - skipped }} {{ uiText('项 · 跳过') }} {{ skipped }} {{ uiText('项') }}</span>
      <button type="button" class="panel-action fq-again" :hidden="!skipped" @click="again">{{ uiText('继续整理跳过的收藏') }}</button>
    </div>
  </div>
  <div class="fq-caption" aria-live="polite"><strong>{{ item?.title }}</strong><span>{{ item?.source }}</span></div>
  <section class="fq-destinations" :aria-label="uiText('选择收藏夹，加入后自动切换下一张')" :hidden="!remaining">
    <div class="fq-folders-head"><strong>{{ uiText('我的收藏夹') }}</strong><span>{{ folders.length }} {{ uiText('个') }}</span></div>
    <div class="fq-folders" :aria-busy="busy || undefined">
      <button v-for="(folder, i) in folders" :key="folder.id" type="button" class="fq-folder ui-press"
        :title="folder.name" :data-quick-folder="folder.id" :aria-keyshortcuts="digit(i)" @click="assign(folder.id)">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round">
          <path d="M2.5 7V5.5a2 2 0 0 1 2-2h5L12 6h7.5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/>
          <path d="M12 10v6m-3-3h6"/>
        </svg>
        <span>{{ folder.name }}</span><kbd v-if="digit(i)">{{ digit(i) }}</kbd>
      </button>
    </div>
  </section>
  <footer class="fq-foot">
    <button type="button" class="bar-btn fq-undo" :disabled="!steps" @click="undo">{{ uiText('撤销') }}</button>
    <button type="button" class="bar-btn fq-skip" :hidden="!remaining" @click="skip">{{ uiText('跳过') }} <kbd>{{ uiText('空格') }}</kbd></button>
    <button type="button" class="bar-btn fq-more" :hidden="!remaining" @click="more($event.currentTarget)">
      {{ folders.length ? uiText('多选 / 新建') : uiText('新建收藏夹') }}
    </button>
  </footer>
</template>
