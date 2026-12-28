<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, ref, shallowRef } from 'vue';
import { AVATAR_PRESETS, PROFILE_LIMITS, avatarInitial } from '@site/app/account-profile.js';
import { ATLAS_ICONS } from '@site/app/icons.js';
import { shakeInvalid } from '@site/app/ui-motion.js';
import Avatar from '../Avatar.vue';
import AvatarCanvas from './AvatarCanvas.vue';

const { uiText } = panelLanguage('account');
const props = defineProps({ profile: Object, editor: Object, disabled: Boolean });
const upload = ref(props.editor.avatar?.kind === 'image');
const file = ref(null), drop = ref(null), stage = ref(null);
const drag = shallowRef(null);
const dragging = ref(false);
const saved = computed(() => !props.editor.image && props.editor.avatar?.kind === 'image');
const initial = computed(() => avatarInitial(props.profile.displayName, props.profile.uid, props.profile.emailMasked));
function pick() {
  if (props.disabled) return;
  file.value.value = '';
  file.value.click();
}

async function accept(image) {
  dragging.value = false;
  if (!image || props.disabled) return;
  drag.value = null;
  await props.editor.load(image);
  if (props.editor.error && drop.value) shakeInvalid(props.editor.image ? stage.value : drop.value);
}

function start(event) {
  if (props.disabled || !props.editor.image || event.button !== 0) return;
  const { offsetX, offsetY } = props.editor.crop;
  drag.value = { id: event.pointerId, x: event.clientX, y: event.clientY, offsetX, offsetY };
  event.currentTarget.setPointerCapture?.(event.pointerId);
}

function move(event) {
  if (props.disabled || drag.value?.id !== event.pointerId) return;
  const side = Math.max(1, event.currentTarget.clientWidth);
  const { offsetX, offsetY, x, y } = drag.value;
  props.editor.adjust({ offsetX: offsetX + (event.clientX - x) / side, offsetY: offsetY + (event.clientY - y) / side });
}

function stop(event) {
  if (drag.value?.id === event.pointerId) drag.value = null;
}

function zoom(delta) {
  if (!props.disabled) props.editor.adjust({ zoom: props.editor.crop.zoom + delta });
}
</script>

<template>
  <section class="acct-section">
    <div class="acct-section-head">
      <div><h3>{{ uiText('自定义头像') }}</h3></div>
      <button class="panel-action is-sm" type="button" data-avatar-reset :disabled="disabled || !(editor.reading || editor.image || editor.avatar)"
        @click="editor.choose(null)">{{ uiText('恢复默认') }}</button>
    </div>
    <div class="seg-tabs acct-avatar-tabs" role="tablist" :aria-label="uiText('头像来源')" style="--seg-count:2" :style="{ '--seg-index': upload ? 1 : 0 }">
      <button type="button" role="tab" data-av-tab="preset" :aria-selected="!upload" @click="upload = false">{{ uiText('预设色卡') }}</button>
      <button type="button" role="tab" data-av-tab="upload" :aria-selected="upload" @click="upload = true">{{ uiText('上传图片') }}</button>
    </div>
    <div data-av-pane="preset" :hidden="upload">
      <div class="acct-preset-grid" role="radiogroup" :aria-label="uiText('预设色卡头像')" data-preset-grid>
        <button v-for="preset in AVATAR_PRESETS" :key="preset.id" class="acct-preset-card ui-press" type="button" role="radio"
          :data-preset="preset.id" :aria-checked="!editor.image && editor.avatar?.preset === preset.id" :disabled="disabled"
          @click="editor.choose({ kind: 'preset', preset: preset.id })">
          <span class="acct-avatar is-preset is-md" :style="{ '--av-bg': preset.bg, '--av-fg': preset.fg }" data-preset-initial aria-hidden="true">{{ initial }}</span>
          <span class="acct-preset-label">{{ preset.label }}</span>
          <span class="acct-preset-check" aria-hidden="true">✓</span>
        </button>
      </div>
    </div>
    <div data-av-pane="upload" :hidden="!upload" :aria-busy="editor.reading || undefined"
      @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="accept($event.dataTransfer?.files?.[0])">
      <input ref="file" class="acct-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-av-file
        :disabled="disabled" @change="accept($event.target.files[0])" />
      <div ref="drop" class="acct-avatar-drop" :class="{ 'is-drag': dragging }" data-av-drop tabindex="0" role="button"
        :aria-label="uiText('选择或拖入头像图片')" :hidden="!!editor.image || saved" @click="pick" @keydown.enter.prevent="pick" @keydown.space.prevent="pick">
        <span class="acct-avatar-drop-ico" aria-hidden="true" v-html="ATLAS_ICONS.upload"></span>
        <div class="acct-avatar-drop-copy">
          <b>{{ uiText('选择或拖入图片') }}</b>
          <small>{{ uiText('支持 PNG、JPG、WebP 和 GIF，最大 5 MB。GIF 会保存为静态头像。自动裁为 256×256 并清除原图元数据。') }}</small>
        </div>
      </div>
      <div class="acct-avatar-current" :class="{ 'is-drag': dragging }" data-av-current :hidden="!saved">
        <span data-current-img><Avatar v-if="saved" :user="profile" size="lg" /></span>
        <div class="acct-avatar-current-copy">
          <b>{{ uiText('当前自定义头像') }}</b>
          <small>{{ uiText('点击右侧更换图片，或直接把新图拖到这里。') }}</small>
        </div>
        <button class="panel-action is-sm" type="button" data-av-pick :disabled="disabled" @click="pick">{{ uiText('更换图片') }}</button>
      </div>
      <div class="acct-crop-box" data-av-crop :hidden="!editor.image">
        <div class="acct-crop-stage-wrap">
          <div ref="stage" class="acct-crop-stage" :class="{ 'is-dragging': !!drag, 'is-drag': dragging }" data-crop-stage>
            <AvatarCanvas class="acct-crop-canvas" data-crop-canvas :aria-label="uiText('拖拽调整头像构图')" :image="editor.image" :crop="editor.crop"
              @pointerdown="start" @pointermove="move" @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop"
              @wheel.prevent="zoom($event.deltaY < 0 ? 0.1 : -0.1)" />
            <div class="acct-crop-viewfinder" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
          </div>
          <div class="acct-crop-controls">
            <div class="acct-crop-zoom-head"><span>{{ uiText('缩放') }}</span><b data-zoom-label>{{ Math.round(editor.crop.zoom * 100) }}%</b></div>
            <div class="acct-crop-zoom-row">
              <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="-0.15" :aria-label="uiText('缩小')" :disabled="disabled" @click="zoom(-0.15)">−</button>
              <input class="acct-zoom-range" type="range" :min="PROFILE_LIMITS.minZoom" :max="PROFILE_LIMITS.maxZoom" step="0.02"
                :value="editor.crop.zoom" :aria-label="uiText('裁剪缩放')" data-zoom-range :disabled="disabled" @input="editor.adjust({ zoom: Number($event.target.value) })" />
              <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="0.15" :aria-label="uiText('放大')" :disabled="disabled" @click="zoom(0.15)">+</button>
            </div>
            <div class="acct-crop-actions">
              <button class="panel-action is-sm" type="button" data-crop-reset :disabled="disabled" @click="editor.adjust()">{{ uiText('复位构图') }}</button>
              <button class="panel-action is-sm" type="button" data-av-pick :disabled="disabled" @click="pick">{{ uiText('换一张') }}</button>
            </div>
            <p class="inline-hint">{{ uiText('拖拽画面调整位置，滚轮或滑块缩放。导出时自动去除原图元数据。') }}</p>
          </div>
        </div>
      </div>
    </div>
    <p class="inline-error" role="alert" data-av-error :hidden="!editor.error">{{ editor.error }}</p>
  </section>
</template>
