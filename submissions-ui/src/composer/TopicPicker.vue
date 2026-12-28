<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject, ref } from 'vue';
import { COMMUNITY_PRESET_TAGS, LIMITS } from '@site/community/constants.js';
import { addSubmissionTags, parseSubmissionTags, toggleSubmissionTag } from '@site/community/submission-tags.js';

const { uiText, uiMsg } = panelLanguage('compose');
const { p } = inject('composer');
const input = ref(null), draft = ref(''), error = ref('');
const tags = computed(() => parseSubmissionTags(p.tags));
const campaign = computed(() => p.zone === 'sfw' ? p.campaign?.tag || '' : '');
const custom = computed(() => tags.value.filter(tag => tag !== campaign.value && !COMMUNITY_PRESET_TAGS.includes(tag)));
const presets = computed(() => COMMUNITY_PRESET_TAGS.filter(tag => tag !== campaign.value));
const hint = computed(() => {
  const prefix = p.mode === 'batch' && p.files.length > 1 ? (uiText('本批共用 ·') + ' ') : '';
  return prefix + (tags.value.length ? uiMsg('已选 {0} / {1}', tags.value.length, LIMITS.tags) : uiMsg('可选，最多 {0} 个', LIMITS.tags));
});

function toggle(tag, event) {
  const next = toggleSubmissionTag(p.tags, tag);
  if (next.limitReached) { error.value = (uiText('最多选') + ' ') + LIMITS.tags + (' ' + uiText('个话题，请先删减')); return; }
  if (!next.added && p.context.topic === tag) p.context = { ...p.context, topic: '' };
  if (event?.detail === 0) event.currentTarget.previousElementSibling?.focus({ preventScroll: true });
  p.tags = next.value;
  error.value = '';
}

function commit() {
  if (p.sealed) return true;
  if (!draft.value.trim()) { draft.value = ''; return true; }
  const result = addSubmissionTags(p.tags, draft.value);
  if (result.error) {
    error.value = result.error;
    return false;
  }
  p.tags = result.value;
  draft.value = '';
  error.value = '';
  return true;
}

function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    draft.value = '';
    error.value = '';
  } else if (!commit()) return;
  input.value.blur();
}

// 直接提交也要校验尚未确认的话题，普通失焦时不抢回焦点。
function commitForSubmit() {
  if (commit()) return true;
  input.value.focus();
  return false;
}
defineExpose({ commit: commitForSubmit });
</script>

<template>
  <div class="sub-field compose-preset-field">
    <div class="compose-field-head">
      <b id="subPresetTagsLabel">{{ uiText('话题') }}</b><small id="subPresetTagsHint" aria-live="polite">{{ hint }}</small>
    </div>
    <div id="subPresetTags" class="sub-cat-list sub-preset-list" role="group" aria-labelledby="subPresetTagsLabel">
      <label class="sub-cat sub-topic-add">
        <input ref="input" id="subTags" type="text" :aria-label="uiText('自定义话题')" autocomplete="off" enterkeyhint="done"
          :placeholder="uiText('输入话题')" v-model="draft" :disabled="p.sealed" :aria-invalid="!!error"
          aria-describedby="subTopicError" @input="error = ''" @keydown="onKey" @blur="commit">
        <svg aria-hidden="true" viewBox="0 0 12 12"><path d="M1.5 6h9M6 1.5v9"/></svg>
        <span aria-hidden="true">{{ uiText('自定义话题') }}</span>
      </label>
      <button v-if="campaign" type="button" class="sub-cat sub-preset-tag sub-topic-campaign ui-press"
        :data-topic-tag="campaign" :title="p.campaign.title" :aria-pressed="tags.includes(campaign)"
        :disabled="p.sealed" @click="toggle(campaign)">{{ uiText('本期征集 · #') }}{{ campaign }}</button>
      <button v-for="tag in presets" :key="tag" type="button" class="sub-cat sub-preset-tag ui-press"
        :data-preset-tag="tag" :data-topic-tag="tag" :aria-pressed="tags.includes(tag)"
        :disabled="p.sealed" @click="toggle(tag)">{{ uiText(tag) }}</button>
      <!-- 失焦时追加到末尾，避免刚点下的常用话题被挤走。 -->
      <button v-for="tag in custom" :key="tag" type="button" class="sub-cat sub-preset-tag ui-press"
        :data-topic-tag="tag" :aria-label="(uiText('移除话题') + ' ') + tag" aria-pressed="true"
        :disabled="p.sealed" @click="toggle(tag, $event)">{{ tag }} <span aria-hidden="true">×</span></button>
    </div>
    <p id="subTopicError" v-show="error" class="sub-err" role="alert">{{ error }}</p>
  </div>
</template>
