<script setup>
import { computed, inject } from 'vue';
import { COMMUNITY_PRESET_TAGS, LIMITS } from '@site/community/constants.js';
import { parseSubmissionTags, toggleSubmissionTag } from '@site/community/compose-core.js';

const { p, invalidAttrs } = inject('composer');
const tags = computed(() => parseSubmissionTags(p.tags));
const hint = computed(() => {
  const prefix = p.mode === 'batch' && p.files.length > 1 ? '本批共用 · ' : '';
  return prefix + (tags.value.length ? `已选 ${tags.value.length} / ${LIMITS.tags}` : `可选，最多 ${LIMITS.tags} 个`);
});
function toggle(tag) {
  const next = toggleSubmissionTag(p.tags, tag, LIMITS.tags);
  if (next.limitReached) { p.error = '话题标签最多 ' + LIMITS.tags + ' 个，删减已有标签后再选'; return; }
  p.tags = next.value;
  p.error = '';
}
</script>

<template>
  <div class="sub-field compose-preset-field">
    <div class="compose-field-head">
      <b id="subPresetTagsLabel">常用标签</b><small id="subPresetTagsHint">{{ hint }}</small>
    </div>
    <div id="subPresetTags" class="sub-cat-list sub-preset-list" role="group" aria-labelledby="subPresetTagsLabel">
      <button v-for="tag in COMMUNITY_PRESET_TAGS" :key="tag" type="button" class="sub-cat sub-preset-tag ui-press"
        :data-preset-tag="tag" :aria-pressed="tags.includes(tag)" :class="{ active: tags.includes(tag) }"
        :disabled="p.sealed" @click="toggle(tag)">{{ tag }}</button>
    </div>
  </div>
  <div class="compose-fold-pair">
    <details id="subMore" class="sub-more" :hidden="p.mode === 'batch'" :open="p.negativeOpen"
      @toggle="p.negativeOpen = $event.target.open">
      <summary>负面提示词</summary>
      <div v-if="p.current" class="sub-more-body">
        <textarea aria-label="负面提示词" id="subNegative" class="compose-negative sleek-scroll" rows="3"
          :maxlength="LIMITS.negative" placeholder="填写需要排除的内容（可选）" v-model="p.current.negative"
          :disabled="p.sealed" v-bind="invalidAttrs('negative', p.current)"></textarea>
      </div>
    </details>
    <details class="sub-more" :key="p.draftId">
      <summary>创作说明与话题</summary>
      <div class="sub-more-body">
        <div class="sub-field">
          <label for="subTags">话题标签</label><input type="text" id="subTags" maxlength="200"
            placeholder="多个标签用逗号分隔" :disabled="p.sealed" v-model="p.tags">
        </div>
        <div class="sub-field">
          <label for="subComment">创作说明</label><textarea id="subComment" class="sleek-scroll" rows="2"
            :maxlength="LIMITS.comment" placeholder="写点生成思路或参数心得（可选）" :disabled="p.sealed" v-model="p.comment"></textarea>
        </div>
      </div>
    </details>
  </div>
  <p id="subProgress" class="compose-progress" aria-live="polite">{{ p.progress }}</p>
</template>
