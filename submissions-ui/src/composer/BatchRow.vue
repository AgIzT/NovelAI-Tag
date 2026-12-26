<script setup>
import { computed, inject, ref, useId, watch } from 'vue';
import { LIMITS, SUBMIT_CATEGORIES } from '@site/community/constants.js';
import { canPickModel } from '@site/community/compose-core.js';
import { categoryReason, sourceLabel } from '@site/community/compose-display.js';
import Characters from './Characters.vue';
import ModelSelect from './ModelSelect.vue';
import ChoiceMenu from './ChoiceMenu.vue';
import SourceChoice from './SourceChoice.vue';
import { parseSubmissionTags } from '@site/community/submission-tags.js';
import ReturnSources from '../ReturnSources.vue';

const props = defineProps({ item: { type: Object, required: true }, index: { type: Number, required: true } });
const { p, remove, invalidAttrs } = inject('composer');
const disabled = computed(() => Boolean(p.busy || props.item.frozen || props.item.submitted));
const label = computed(() => '图 ' + (props.index + 1));
const categories = [{ label: '内容分类', items: SUBMIT_CATEGORIES.map(value => ({ label: value, value })) }];
const more = ref(false), extraId = useId();
watch(() => p.invalid, invalid => {
  if (invalid?.name === 'negative' && invalid.key === props.item.requestKey) more.value = true;
});
</script>

<template>
  <section class="compose-batch-row" :data-batch-index="index">
    <div class="compose-batch-image">
      <img :src="item.url" :alt="label">
      <button v-if="!disabled" type="button" class="sub-remove ui-press" :data-remove="index"
        :aria-label="'移除第 ' + (index + 1) + ' 张图'" @click="remove(index, $event.currentTarget)">×</button>
    </div>
    <div class="compose-batch-fields">
      <input class="compose-batch-title" :aria-label="label + ' 标题'" placeholder="填写作品标题" data-batch-field="title"
        :maxlength="LIMITS.title" v-model="item.title" :disabled="disabled">
      <div class="compose-batch-meta">
        <ChoiceMenu :label="label + ' 分类'" data-batch-field="category" :groups="categories" :value="item.category"
          :disabled="disabled" @choose="item.category = $event" />
        <ModelSelect v-if="canPickModel(item)" :item="item" :label="label + ' 所用模型'" data-batch-field="model" :disabled="disabled" />
      </div>
      <ReturnSources :choice="item.returnChoice" :images="[item]" :nsfw="p.zone === 'nsfw'"
        :pure="parseSubmissionTags(p.tags).includes('纯画师串')" :disabled="disabled || !!p.pending" />
      <textarea class="compose-text" rows="2" :aria-label="label + ' 正向提示词'" placeholder="填写正向提示词" data-batch-field="prompt"
        :maxlength="LIMITS.prompt" v-model="item.prompt" :disabled="disabled" v-bind="invalidAttrs('prompt', item)"></textarea>
      <div class="compose-batch-signals">
        <span class="compose-signal" :class="{ 'is-manual': !item.detected }">{{ sourceLabel(item.detected) }}</span>
        <small class="compose-batch-hint">{{ categoryReason(item, item.category) }}</small>
      </div>
      <button type="button" class="compose-disclosure ui-press" :aria-expanded="more" :aria-controls="extraId"
        @click="more = !more">负面与角色词{{ item.characterPrompts.length ? ' · ' + item.characterPrompts.length + ' 组角色' : '' }}</button>
      <div :id="extraId" class="compose-reveal" :inert="!more"><div>
        <textarea class="compose-text" placeholder="填写负面提示词" rows="2" :aria-label="label + ' 负面提示词'" data-batch-field="negative" :maxlength="LIMITS.negative"
          :disabled="disabled" v-model="item.negative" v-bind="invalidAttrs('negative', item)"></textarea>
        <Characters data-batch-characters :characters="item.characterPrompts" :disabled="disabled" />
        <SourceChoice v-if="item.detected && p.hasSource" :item="item" :disabled="disabled" batch />
      </div></div>
      <small v-if="item.submitted || item.error" role="status">{{ item.submitted ? '已提交' : item.error }}</small>
    </div>
  </section>
</template>
