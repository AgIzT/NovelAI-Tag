<script setup>
import { panelLanguage } from '../panel-language.js';
import { inject } from 'vue';
import { LIMITS } from '@site/community/constants.js';
import { canPickModel, sensitiveHint } from '@site/community/compose-core.js';
import { sourceLabel } from '@site/community/compose-display.js';
import Characters from './Characters.vue';
import ModelSelect from './ModelSelect.vue';
import SourceChoice from './SourceChoice.vue';
import { parseSubmissionTags } from '@site/community/submission-tags.js';
import ReturnSources from '../ReturnSources.vue';
import { promptChanged } from './revision.js';

const { uiText } = panelLanguage('compose');
const { p, invalidAttrs } = inject('composer');
</script>

<template>
  <div class="compose-main">
    <div class="compose-fields">
      <div class="compose-title-row">
        <label class="compose-title">
          <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 5 4 4M4 20l4.5-1L21 6.5a2 2 0 0 0 0-2.8L20.3 3a2 2 0 0 0-2.8 0L5 15.5Z"/>
          </svg>
          <input type="text" id="subTitle" :aria-label="uiText('作品标题')" :maxlength="LIMITS.title" :title="p.shared.title"
            :placeholder="uiText('填写作品标题')" v-model="p.shared.title" :disabled="p.sealed">
        </label>
        <ModelSelect v-if="canPickModel(p.current)" id="subModel" :item="p.current" :disabled="p.sealed" />
      </div>
      <ReturnSources v-if="p.editing && !p.previewLocked" v-model="p.returnChoice.ids" :nsfw="p.editing.nsfw"
        :exclude-id="p.editing.id" :before="p.editing.firstPublishedAt || p.editing.createdAt" :disabled="p.sealed" />
      <ReturnSources v-else-if="!p.editing" :choice="p.returnChoice" :images="p.files" :nsfw="p.zone === 'nsfw'"
        :pure="parseSubmissionTags(p.tags).includes('纯画师串')" :disabled="p.sealed || !!p.pending" />
      <div class="compose-writing">
        <div class="compose-field-head">
          <label for="subPrompt">{{ uiText('正向提示词') }}</label>
          <span id="subPromptSrc" class="compose-signal" :class="{ 'is-manual': !p.current.detected }">{{ p.editing &&
            (p.current.promptEdited || promptChanged(p.current)) ? uiText('作者编辑') : p.current.originalRow ?
            (p.current.hasParams ? uiText('原图含参数') : uiText('原投稿')) : sourceLabel(p.current.detected) }}</span>
        </div>
        <textarea id="subPrompt" class="compose-text sleek-scroll" :maxlength="LIMITS.prompt" rows="2" :placeholder="uiText('填写与成品图对应的正向词')"
          v-model="p.current.prompt" :disabled="p.sealed" v-bind="invalidAttrs('prompt', p.current)"></textarea>
      </div>
      <SourceChoice id="subParamChoice" :item="p.current" :disabled="p.sealed" />
      <Characters id="subCharacters" :characters="p.current.characterPrompts" :disabled="p.sealed" :editable="!!p.editing" />
      <small id="subHint" class="compose-sensitive">{{ sensitiveHint(p.current.prompt, p.current.characterPrompts) ? uiText('提示词看起来好像有NSFW,提示核对分区') : '' }}</small>
    </div>
  </div>
</template>
