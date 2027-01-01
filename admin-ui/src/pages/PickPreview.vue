<script setup>
import { computed, nextTick, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { S, sub, catOf } from '../state.js';
import { byline, day } from '../ui.js';
import { imageFileLabel, openOriginal } from '../media.js';
import { promptsFor } from './parts.js';
import { stage } from './picks.js';
import PickOriginal from './PickOriginal.vue';
import { open as edit } from './drawer.js';
import Photo from '../shared/Photo.vue';
import PickButton from './PickButton.vue';
import Icon from '../shared/Icon.vue';

const props = defineProps({ ids: Array, start: String, offset: Number, total: Number, loading: Boolean, pageError: String });
const emit = defineEmits(['close', 'page', 'edit']);
const panel = ref(null);
const strip = ref(null);
const id = ref(props.start);
const position = computed(() => props.ids.indexOf(id.value));
const item = computed(() => sub(id.value));
const index = ref(0);
const image = computed(() => item.value?.images[index.value]);
const prompts = computed(() => promptsFor(item.value, index.value));
const number = computed(() => (props.offset || 0) + position.value + 1);
const count = computed(() => props.total ?? props.ids.length);
let turning = 0;
onMounted(() => panel.value.showModal());
onBeforeUnmount(() => panel.value?.close());
watch(id, () => {
  index.value = item.value?.coverIndex || 0;
  if (index.value >= (item.value?.images.length || 0)) index.value = 0;
}, { immediate: true });
watch([index, id, strip], () => {
  strip.value?.children[index.value]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}, { flush: 'post' });
watch(() => props.ids, ids => {
  if (turning) {
    id.value = turning > 0 ? ids[0] : ids.at(-1);
    turning = 0;
  }
  if (!ids.includes(id.value)) close();
});
watch(() => props.pageError, error => { if (error) turning = 0; });

function close() { emit('close', id.value); }
function openEditor() {
  close();
  emit('edit');
  nextTick(() => edit(id.value));
}
function move(step) {
  if (props.loading || number.value + step < 1 || number.value + step > count.value) return;
  const next = props.ids[position.value + step];
  if (next) id.value = next;
  else { turning = step; emit('page', step); }
}
function keydown(event) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  const k = event.key.toLowerCase();
  if (k === 'j' || k === 'k') move(k === 'j' ? 1 : -1);
  else if (k === 'f') { if (!event.repeat) stage(item.value); }
  else if (k === 'arrowleft' || k === 'arrowright') {
    const step = k === 'arrowleft' ? -1 : 1;
    const length = item.value.images.length;
    if (length < 2) move(step);
    else index.value = (index.value + step + length) % length;
  } else return;
  event.preventDefault();
}
</script>

<template>
  <dialog class="pick-preview" ref="panel" aria-label="精选大图预览" @cancel.prevent="close" @keydown="keydown">
    <template v-if="item">
      <div class="preview-stage">
        <div class="preview-image">
          <Photo :image="image" :key="item.id + ':' + index" eager />
          <button v-if="image?.file" class="preview-original ui-press" @click="openOriginal(image, item.title)">
            <Icon name="external" />{{ imageFileLabel(image) }}
          </button>
        </div>
        <div v-if="item.images.length > 1" class="thumbs" ref="strip">
          <button v-for="(one, i) in item.images" :key="one.file || i" class="ui-press" :class="{on: i === index}"
                  :aria-label="'第 ' + (i + 1) + ' 张'" :aria-pressed="i === index" @click="index = i"><Photo :image="one" /></button>
        </div>
      </div>
      <div class="preview-details">
        <div class="preview-toolbar">
          <span class="counter">{{ number }} / {{ count }} 篇</span>
          <button class="tool ui-press" aria-label="关闭预览" title="关闭预览 (Esc)" autofocus @click="close"><Icon name="close" /></button>
        </div>
        <div class="preview-scroll" :key="item.id">
          <h2>{{ item.title || '未命名作品' }}</h2>
          <div class="meta">{{ byline(item) }} · {{ day(item.publishedAt || item.createdAt) }}</div>
          <div class="chips">
            <span v-if="item.returnOnly" class="chip accent">仅作返图</span>
            <span v-if="item.nsfw" class="chip red">NSFW</span>
            <PickOriginal :item="item" />
            <span class="chip">{{ catOf(item) }}</span>
            <span v-if="image?.model || item.model" class="chip">{{ image?.model || item.model }}</span>
            <span v-if="item.images.length > 1" class="chip">第 {{ index + 1 }} / {{ item.images.length }} 张</span>
            <span v-for="tag in item.tags" :key="tag" class="chip accent">#{{ tag }}</span>
          </div>
          <p v-if="item.comment">{{ item.comment }}</p>
          <div v-if="prompts.prompt" class="block"><h3>正向提示词{{ prompts.suffix }}</h3><pre class="prompt">{{ prompts.prompt }}</pre></div>
          <button class="btn ghost sm ui-press" @click="openEditor">编辑投稿 <Icon name="arrow" /></button>
        </div>
        <div class="preview-ops">
          <small v-if="pageError" role="alert">{{ pageError }}，请重新翻页。</small>
          <small v-else-if="S.picks.has(item.id)" role="status">待{{ S.picks.get(item.id).featured ? '加入' : '移出' }}精选，关闭预览后统一保存</small>
          <PickButton :item="item" full />
          <button class="btn ui-press" :disabled="loading || number <= 1" @click="move(-1)"><Icon name="prev" />上一篇 <kbd>K</kbd></button>
          <button class="btn ui-press" :disabled="loading || number >= count" @click="move(1)">下一篇 <kbd>J</kbd><Icon name="next" /></button>
        </div>
      </div>
    </template>
  </dialog>
</template>
