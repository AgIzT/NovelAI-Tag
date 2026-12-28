<script setup>
import { panelLanguage } from '../panel-language.js';
import { inject, ref, watch } from 'vue';
import { LIMITS, SUBMIT_CATEGORIES } from '@site/community/constants.js';
import { categoryReason } from '@site/community/compose-display.js';

const { uiText } = panelLanguage('compose');
const { p, invalidAttrs } = inject('composer');
const commentOpen = ref(false);
watch(() => p.draftId, () => { commentOpen.value = false; });
</script>

<template>
  <div class="compose-extras">
    <div class="compose-tools">
      <button v-if="p.mode === 'set'" type="button" id="subMore" class="compose-disclosure ui-press"
        aria-controls="subNegativeBody" :aria-expanded="p.negativeOpen" @click="p.negativeOpen = !p.negativeOpen">
        <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>
        {{ uiText('负面提示词') }}<i v-if="p.current?.negative.trim()" :aria-label="uiText('已填写')"></i>
      </button>
      <button type="button" class="compose-disclosure ui-press" aria-controls="subCommentBody"
        :aria-expanded="commentOpen" @click="commentOpen = !commentOpen">
        <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 3h14a1 1 0 0 1 1 1v11l-6 6H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 21v-6h6M8 8h8M8 12h4"/>
        </svg>
        {{ uiText('说明') }}<i v-if="p.comment.trim()" :aria-label="uiText('已填写')"></i>
      </button>
    </div>
    <div v-if="p.mode === 'set' && p.current" id="subNegativeBody" class="compose-reveal" :inert="!p.negativeOpen">
      <div><label class="compose-extra">
        <span>{{ uiText('负面') }}</span>
        <textarea :aria-label="uiText('负面提示词')" id="subNegative" class="compose-text sleek-scroll" rows="2"
          :maxlength="LIMITS.negative" :placeholder="uiText('填写需要排除的内容')" v-model="p.current.negative"
          :disabled="p.sealed" v-bind="invalidAttrs('negative', p.current)"></textarea>
      </label></div>
    </div>
    <div id="subCommentBody" class="compose-reveal" :inert="!commentOpen">
      <div><label class="compose-extra">
        <span>{{ uiText('说明') }}</span>
        <textarea id="subComment" :aria-label="uiText('说明')" class="compose-text sleek-scroll" rows="2"
          :maxlength="LIMITS.comment" :placeholder="uiText('写点生成思路或参数心得')" :disabled="p.sealed" v-model="p.comment"></textarea>
      </label></div>
    </div>
  </div>
  <div v-if="p.mode === 'set' && p.current" class="compose-category">
    <div class="compose-field-head">
      <b id="subCategoryLabel">{{ uiText('内容分类') }}</b><small id="subCategoryHint">{{ categoryReason(p.current, p.shared.category) }}</small>
    </div>
    <div id="subCategoryList" class="sub-cat-list" role="group" aria-labelledby="subCategoryLabel">
      <button v-for="cat in SUBMIT_CATEGORIES" :key="cat" type="button" class="sub-cat ui-press" :data-cat="cat"
        :class="{ active: p.shared.category === cat }" :aria-pressed="p.shared.category === cat"
        :disabled="p.sealed" @click="p.shared.category = cat">{{ uiText(cat) }}</button>
    </div>
    <input id="subCategory" type="hidden" :value="p.shared.category">
  </div>
</template>
