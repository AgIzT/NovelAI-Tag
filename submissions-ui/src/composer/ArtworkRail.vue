<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject, ref, watch } from 'vue';
import { canRemove } from './draft.js';
import { titleFor } from '@site/community/compose-core.js';
import { effectiveDisplayName } from '@site/app/account-profile.js';
import { animateUi } from '@site/app/ui-motion.js';
import DropButton from './DropButton.vue';
import Byline from './Byline.vue';

const { uiText, uiMsg } = panelLanguage('compose');
defineEmits(['pick']);
const { p, remove, setCover, setMode, batchLimit, replaceImage, moveImage, hasUploads, editNote } = inject('composer');
const replacement = ref(null);
function chooseReplacement(event) {
  void replaceImage(event.target.files[0], p.activeIndex);
  event.target.value = '';
}
const preview = ref(null);
const credit = computed(() => {
  const user = p.account.user;
  const author = user && !p.anonymous ? effectiveDisplayName(user.displayName, user.uid) : uiText('匿名');
  const count = p.files.length;
  const order = (p.mode === 'set' && p.activeIndex === p.coverIndex ? (uiText('封面 ·') + ' ') : (uiText('图') + ' ')) + (p.activeIndex + 1);
  return [uiText(p.entry.category), !p.editing || p.editing.canByline ? author : '', p.current.model, count > 1 ? order + ' / ' + count : ''].filter(Boolean).join(' · ');
});
watch(() => p.current?.url, (url, previous) => {
  if (previous && url && p.mode === 'set') animateUi(preview.value, [{ opacity: .55 }, { opacity: 1 }]);
}, { flush: 'post' });
watch(() => [p.activeIndex, p.current?.requestKey], () => {
  if (!p.editing || !p.opened) return;
  const rail = preview.value?.closest('.compose-rail')?.querySelector('#subPreviews');
  const thumb = rail?.querySelector('[aria-pressed="true"]');
  if (thumb && rail.scrollWidth > rail.clientWidth) {
    const item = thumb.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
    rail.scrollLeft += Math.min(0, item.left - bounds.left) + Math.max(0, item.right - bounds.right);
  }
}, { flush: 'post' });
</script>

<template>
  <aside class="compose-sidebar sleek-scroll">
    <div class="compose-rail" id="subRail">
      <div class="compose-card">
        <div class="compose-card-media">
          <div class="compose-card-tools">
            <button type="button" class="compose-card-cover ui-press" id="subSetCover"
              :hidden="p.mode !== 'set' || p.activeIndex === p.coverIndex || p.fixed" @click="setCover">{{ uiText('设为封面') }}</button>
            <button v-if="p.mode === 'set' && canRemove(p, p.current)" type="button" class="compose-remove-current ui-press"
              :aria-label="(uiText('移除第') + ' ') + (p.activeIndex + 1) + (' ' + uiText('张图'))" @click="remove(p.activeIndex, $event.currentTarget)">{{ uiText('移除') }}</button>
          </div>
          <img ref="preview" id="subPreviewImage" :src="p.current.url" :alt="uiText('当前图片的作品卡预览')">
        </div>
        <div class="compose-card-caption">
          <b id="subPreviewTitle">{{ p.entry.title || titleFor(p.current) }}</b><small id="subPreviewCredit" :title="credit">{{ credit }}</small>
        </div>
      </div>
      <div class="compose-thumbs-wrap" id="subDropSlot">
        <div id="subPreviews" class="sub-previews" :aria-label="uiText('选择要编辑的图片')">
          <div v-for="(image, i) in p.files" :key="image.requestKey" class="sub-preview" :class="{ 'is-current': i === p.activeIndex }">
            <button type="button" class="sub-select ui-press" :data-pick="i" :aria-pressed="i === p.activeIndex"
              :aria-label="uiMsg('编辑第 {0} 张', i + 1)" @click="p.activeIndex = i">
              <img :src="image.url" alt="">
              <span>{{ image.submitted ? uiText('已提交') : p.mode === 'set' && p.files.length > 1 && i === p.coverIndex ? uiText('封面') : uiMsg('图 {0}', i + 1) }}</span>
            </button>
            <button v-if="canRemove(p, image)" class="sub-remove ui-press"
              type="button" :aria-label="uiMsg('移除第 {0} 张', i + 1)" :data-remove="i" @click="remove(i, $event.currentTarget)">×</button>
          </div>
        </div>
        <DropButton @pick="$emit('pick')" />
      </div>
    </div>
    <div v-if="p.editing" class="compose-edit-controls">
      <input ref="replacement" id="subReplaceFile" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="chooseReplacement">
      <button type="button" class="ui-press" :disabled="p.fixed || !!p.parsing" @click="replacement.click()">
        <svg class="ai-ico" aria-hidden="true" viewBox="0 0 24 24"><path d="M3 9a9 9 0 0 1 15-3l3 3m0-6v6h-6M21 15a9 9 0 0 1-15 3l-3-3m0 6v-6h6"/></svg>{{ uiText('换图') }}
      </button>
      <template v-if="p.files.length > 1">
        <button type="button" class="ui-press" :disabled="p.fixed || !!p.parsing || !p.activeIndex" @click="moveImage(-1)">{{ uiText('前移') }}</button>
        <button type="button" class="ui-press" :disabled="p.fixed || !!p.parsing || p.activeIndex === p.files.length - 1" @click="moveImage(1)">{{ uiText('后移') }}</button>
      </template>
    </div>
    <p v-if="p.editing && hasUploads" class="compose-edit-note" data-edit-note>{{ editNote }}</p>
    <div class="compose-modes" id="subModes" :hidden="!!p.editing || p.files.length < 2">
      <b id="subModeCount">{{ p.files.length }} {{ uiText('张作品') }}</b>
      <div class="compose-segments" role="group" :aria-label="uiText('多图投稿方式')">
        <button v-for="(label, mode) in { set: uiText('合为套图'), batch: uiText('逐张投稿') }" :key="mode" type="button"
          class="ui-press" :data-mode="mode" :aria-pressed="p.mode === mode" :disabled="p.fixed" @click="setMode(mode)">{{ label }}</button>
      </div>
    </div>
    <p id="subBatchLimit" class="inline-hint" :hidden="!batchLimit">{{ batchLimit }}</p>
    <Byline v-if="!p.editing || p.editing.canByline" />
  </aside>
</template>
