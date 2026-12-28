<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import { COMMUNITY_CATEGORIES, COMMUNITY_PRESET_TAGS } from '@site/community/constants.js';
import { parseSubmissionTags, toggleSubmissionTag } from '@site/community/submission-tags.js';
import { effectiveDisplayName } from '@site/app/account-profile.js';
import Avatar from './Avatar.vue';
import EditField from './EditField.vue';
import ReturnSources from './ReturnSources.vue';
import { provideReturnCatalog } from './return-catalog.js';
import * as returnApi from '@site/community/return-candidates.js';

const { uiText } = panelLanguage('mine');
const { p, act } = inject('submissions');
const user = computed(() => p.account.user);
const data = computed(() => p.editor.data);
const draft = computed(() => p.editor.draft);
const full = computed(() => data.value.scope === 'full');
const hidden = computed(() => p.current.hidden || (data.value.nsfw && !p.catalog.nsfwVisible));
provideReturnCatalog(() => p.active && !!p.editor?.data && !!p.current && !hidden.value, returnApi);
const busy = computed(() => p.busy.has(p.drawerId));
const locked = computed(() => !full.value ? uiText('提示词与例图') : data.value.characters ? uiText('例图与角色提示词') : uiText('例图'));
const tagLimit = computed(() => data.value.limits?.tags || 8);
const selectedTags = computed(() => parseSubmissionTags(draft.value.tags));
function togglePresetTag(tag) {
  if (busy.value) return;
  const next = toggleSubmissionTag(draft.value.tags, tag, tagLimit.value);
  if (!next.limitReached) draft.value.tags = next.value;
}
</script>

<template>
  <form id="ownerEditForm" class="owner-edit" data-edit-form :data-id="p.drawerId" :data-busy="busy" novalidate
    @submit.prevent="act(p.current, 'save')">
    <EditField v-if="data.images.length > 1" field="coverIndex" :label="uiText('封面')">
      <div class="owner-edit-covers" role="group" :aria-label="uiText('选择封面')">
        <button v-for="(src, i) in data.images" :key="i" type="button" class="owner-edit-cover ui-press"
          :data-cover="i" :aria-pressed="draft.coverIndex === i" :aria-label="(uiText('第') + ' ') + (i + 1) + (' ' + uiText('张设为封面'))"
          :disabled="busy" @click="draft.coverIndex = i">
          <img v-if="!hidden && src" :src="src" alt="" loading="lazy" decoding="async">
          <span v-else>{{ i + 1 }}</span><i>{{ uiText('封面') }}</i>
        </button>
      </div>
    </EditField>
    <EditField field="title" :label="uiText('作品标题')" input="ownerEditTitle" :placeholder="uiText('留空时自动命名')" />
    <EditField v-if="!hidden && Array.isArray(data.fields.returnSourceIds)" field="returnSourceIds" :label="uiText('参考来源')">
      <ReturnSources v-model="draft.returnSourceIds" :nsfw="!!data.nsfw" :exclude-id="p.drawerId"
        :before="data.firstPublishedAt || data.createdAt" :disabled="busy" />
    </EditField>
    <EditField field="category" :label="uiText('内容分类')">
      <div class="sub-cat-list" role="group" :aria-label="uiText('内容分类')">
        <button v-for="cat in COMMUNITY_CATEGORIES" :key="cat" type="button" class="sub-cat ui-press"
          :class="{ active: draft.category === cat }" :data-cat="cat" :aria-pressed="draft.category === cat"
          :disabled="busy" @click="draft.category = cat">{{ uiText(cat) }}</button>
      </div>
    </EditField>
    <EditField field="tags" :label="uiText('话题标签')" input="ownerEditTags" :placeholder="uiText('多个标签用逗号分隔')" error-id="ownerEditTagsErr">
      <div class="sub-cat-list sub-preset-list" role="group" :aria-label="uiText('常用标签')">
        <button v-for="tag in COMMUNITY_PRESET_TAGS" :key="tag" type="button" class="sub-cat sub-preset-tag ui-press"
          :class="{ active: selectedTags.includes(tag) }" :data-preset-tag="tag"
          :aria-pressed="selectedTags.includes(tag)"
          :disabled="busy || (!selectedTags.includes(tag) && selectedTags.length >= tagLimit)"
          @click="togglePresetTag(tag)">{{ uiText(tag) }}</button>
      </div>
    </EditField>
    <EditField field="comment" :label="uiText('创作说明')" input="ownerEditComment" :rows="3" :placeholder="uiText('写点生成思路或参数心得（可选）')" />
    <template v-if="full">
      <EditField field="prompt" :label="uiText('正向提示词')" input="ownerEditPrompt" :rows="4" error-id="ownerEditPromptErr" />
      <EditField field="negative" :label="uiText('负面提示词')" input="ownerEditNegative" :rows="3" />
    </template>
    <EditField v-if="data.canByline && user" field="anonymous" :label="uiText('署名')">
      <div class="owner-edit-seg" role="group" :aria-label="uiText('署名方式')">
        <button type="button" data-anon="0" :aria-pressed="!draft.anonymous" :disabled="busy" @click="draft.anonymous = false">
          <Avatar :user="user" />{{ effectiveDisplayName(user.displayName, user.uid) || uiText('已登录账号') }}
        </button>
        <button type="button" data-anon="1" :aria-pressed="draft.anonymous" :disabled="busy" @click="draft.anonymous = true">
          <span class="owner-edit-anon" aria-hidden="true">?</span>{{ uiText('匿名') }}
        </button>
      </div>
    </EditField>
    <details class="owner-edit-locked">
      <summary>
        <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></svg>
        {{ locked }}<small>{{ uiText('不能修改') }}</small>
      </summary>
      <div class="owner-edit-locked-body">
        <div>
          <h4>{{ uiText('例图') }} {{ data.images.length }} {{ uiText('张') }}</h4>
          <div class="owner-edit-locked-imgs">
            <span v-for="(src, i) in data.images" :key="i">
              <img v-if="!hidden && src" :src="src" alt="" loading="lazy" decoding="async"><em v-else>{{ i + 1 }}</em>
            </span>
          </div>
        </div>
        <template v-if="!full">
          <div><h4>{{ uiText('正向提示词') }}</h4><pre>{{ data.prompt }}</pre></div>
          <div v-if="data.negative"><h4>{{ uiText('负面提示词') }}</h4><pre>{{ data.negative }}</pre></div>
        </template>
        <div v-if="data.characters"><h4>{{ uiText('角色提示词') }}</h4><p>{{ data.characters }} {{ uiText('组') }}</p></div>
        <p>{{ uiText('当前是旧版编辑表单。如需逐图修改，请刷新页面后重新打开。') }}</p>
      </div>
    </details>
  </form>
</template>
