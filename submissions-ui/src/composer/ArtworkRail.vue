<script setup>
import { computed, inject, ref, watch } from 'vue';
import { canRemove } from './draft.js';
import { titleFor } from '@site/community/compose-core.js';
import { effectiveDisplayName } from '@site/app/account-profile.js';
import { animateUi } from '@site/app/ui-motion.js';
import DropButton from './DropButton.vue';
import Byline from './Byline.vue';

defineEmits(['pick']);
const { p, remove, setCover, setMode, batchLimit } = inject('composer');
const preview = ref(null);
const credit = computed(() => {
  const user = p.account.user;
  const author = user && !p.anonymous ? effectiveDisplayName(user.displayName, user.uid) : '匿名';
  const count = p.files.length;
  const order = p.mode === 'set' && p.activeIndex === 0 ? '封面 · 1' : '图 ' + (p.activeIndex + 1);
  return [p.entry.category, author, p.current.model, count > 1 ? order + ' / ' + count : ''].filter(Boolean).join(' · ');
});
watch(() => p.current?.url, (url, previous) => {
  if (previous && url && p.mode === 'set') animateUi(preview.value, [{ opacity: .55 }, { opacity: 1 }]);
}, { flush: 'post' });
</script>

<template>
  <aside class="compose-sidebar sleek-scroll">
    <div class="compose-rail" id="subRail">
      <div class="compose-card">
        <div class="compose-card-media">
          <div class="compose-card-tools">
            <button type="button" class="compose-card-cover ui-press" id="subSetCover"
              :hidden="p.mode !== 'set' || p.activeIndex === 0 || p.fixed" @click="setCover">设为封面</button>
            <button v-if="p.mode === 'set' && canRemove(p, p.current)" type="button" class="compose-remove-current ui-press"
              :aria-label="'移除第 ' + (p.activeIndex + 1) + ' 张图'" @click="remove(p.activeIndex, $event.currentTarget)">移除</button>
          </div>
          <img ref="preview" id="subPreviewImage" :src="p.current.url" alt="当前图片的作品卡预览">
        </div>
        <div class="compose-card-caption">
          <b id="subPreviewTitle">{{ p.entry.title || titleFor(p.current) }}</b><small id="subPreviewCredit">{{ credit }}</small>
        </div>
      </div>
      <div class="compose-thumbs-wrap" id="subDropSlot">
        <div id="subPreviews" class="sub-previews" aria-label="选择要编辑的图片">
          <div v-for="(image, i) in p.files" :key="image.requestKey" class="sub-preview" :class="{ 'is-current': i === p.activeIndex }">
            <button type="button" class="sub-select ui-press" :data-pick="i" :aria-pressed="i === p.activeIndex"
              :aria-label="'编辑第 ' + (i + 1) + ' 张'" @click="p.activeIndex = i">
              <img :src="image.url" alt="">
              <span>{{ image.submitted ? '已提交' : p.mode === 'set' && p.files.length > 1 && i === 0 ? '封面' : '图 ' + (i + 1) }}</span>
            </button>
            <button v-if="canRemove(p, image)" class="sub-remove ui-press"
              type="button" :aria-label="'移除第 ' + (i + 1) + ' 张'" :data-remove="i" @click="remove(i, $event.currentTarget)">×</button>
          </div>
        </div>
        <DropButton @pick="$emit('pick')" />
      </div>
    </div>
    <div class="compose-modes" id="subModes" :hidden="p.files.length < 2">
      <b id="subModeCount">{{ p.files.length }} 张作品</b>
      <div class="compose-segments" role="group" aria-label="多图投稿方式">
        <button v-for="(label, mode) in { set: '合为套图', batch: '逐张投稿' }" :key="mode" type="button"
          class="ui-press" :data-mode="mode" :aria-pressed="p.mode === mode" :disabled="p.fixed" @click="setMode(mode)">{{ label }}</button>
      </div>
    </div>
    <p id="subBatchLimit" class="inline-hint" :hidden="!batchLimit">{{ batchLimit }}</p>
    <Byline />
  </aside>
</template>
