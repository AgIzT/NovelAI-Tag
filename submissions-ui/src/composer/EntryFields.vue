<script setup>
import { inject } from 'vue';
import { LIMITS, SUBMIT_CATEGORIES } from '@site/community/constants.js';
import { canPickModel, sensitiveHint } from '@site/community/compose-core.js';
import { categoryReason, sourceLabel } from '@site/community/compose-display.js';
import Characters from './Characters.vue';
import ModelSelect from './ModelSelect.vue';
import SourceChoice from './SourceChoice.vue';

const { p, invalidAttrs } = inject('composer');
</script>

<template>
  <div class="compose-main">
    <div class="compose-fields">
      <div class="sub-field">
        <div class="compose-field-head">
          <label for="subPrompt">正向提示词</label>
          <span id="subPromptSrc" class="compose-signal" :class="{ 'is-manual': !p.current.detected }">{{ sourceLabel(p.current.detected) }}</span>
        </div>
        <textarea id="subPrompt" class="mono sleek-scroll" :maxlength="LIMITS.prompt" rows="3" placeholder="填写与成品图对应的正向词"
          v-model="p.current.prompt" :disabled="p.sealed" v-bind="invalidAttrs('prompt', p.current)"></textarea>
      </div>
      <SourceChoice id="subParamChoice" :item="p.current" :disabled="p.sealed" />
      <Characters id="subCharacters" :characters="p.current.characterPrompts" :disabled="p.sealed" />
      <div class="sub-field" id="subModelField" :hidden="!canPickModel(p.current)">
        <div class="compose-field-head"><label for="subModel">所用模型</label><small>可选</small></div>
        <ModelSelect id="subModel" :item="p.current" :disabled="p.sealed" />
      </div>
      <div class="sub-field">
        <div class="compose-field-head">
          <b id="subCategoryLabel">内容分类</b><small id="subCategoryHint">{{ categoryReason(p.current, p.shared.category) }}</small>
        </div>
        <div id="subCategoryList" class="sub-cat-list" role="group" aria-labelledby="subCategoryLabel">
          <button v-for="cat in SUBMIT_CATEGORIES" :key="cat" type="button" class="sub-cat ui-press" :data-cat="cat"
            :class="{ active: p.shared.category === cat }" :aria-pressed="p.shared.category === cat"
            :disabled="p.sealed" @click="p.shared.category = cat">{{ cat }}</button>
        </div>
        <input id="subCategory" type="hidden" :value="p.shared.category">
      </div>
      <div class="sub-field">
        <label for="subTitle">作品标题</label><input type="text" id="subTitle" :maxlength="LIMITS.title"
          placeholder="留空时自动命名" v-model="p.shared.title" :disabled="p.sealed">
      </div>
      <small id="subHint" class="compose-sensitive">{{ sensitiveHint(p.current.prompt, p.current.characterPrompts) ? '提示词看起来好像有NSFW,提示核对分区' : '' }}</small>
    </div>
  </div>
</template>
