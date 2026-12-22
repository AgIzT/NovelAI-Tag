<script setup>
import { computed, inject } from 'vue';
import { LIMITS, SUBMIT_CATEGORIES } from '@site/community/constants.js';
import { canPickModel } from '@site/community/compose-core.js';
import { categoryReason, sourceLabel } from '@site/community/compose-display.js';
import Characters from './Characters.vue';
import ModelSelect from './ModelSelect.vue';
import SourceChoice from './SourceChoice.vue';

const props = defineProps({ item: { type: Object, required: true }, index: { type: Number, required: true } });
const { p, remove, invalidAttrs } = inject('composer');
const disabled = computed(() => Boolean(p.busy || props.item.frozen || props.item.submitted));
const label = computed(() => '图 ' + (props.index + 1));
</script>

<template>
  <section class="compose-batch-row" :data-batch-index="index">
    <div class="compose-batch-image">
      <img :src="item.url" :alt="label">
      <button v-if="!disabled" type="button" class="sub-remove ui-press" :data-remove="index"
        :aria-label="'移除第 ' + (index + 1) + ' 张图'" @click="remove(index, $event.currentTarget)">×</button>
    </div>
    <div class="compose-batch-fields">
      <input :aria-label="label + ' 标题'" data-batch-field="title" :maxlength="LIMITS.title" v-model="item.title" :disabled="disabled">
      <div class="compose-batch-meta">
        <select :aria-label="label + ' 分类'" data-batch-field="category" v-model="item.category" :disabled="disabled">
          <option v-for="cat in SUBMIT_CATEGORIES" :key="cat">{{ cat }}</option>
        </select>
        <ModelSelect v-if="canPickModel(item)" :item="item" :aria-label="label + ' 所用模型'" data-batch-field="model"
          empty="所用模型（可选）" :disabled="disabled" />
      </div>
      <textarea class="mono" rows="2" :aria-label="label + ' 正向提示词'" placeholder="填写正向提示词" data-batch-field="prompt"
        :maxlength="LIMITS.prompt" v-model="item.prompt" :disabled="disabled" v-bind="invalidAttrs('prompt', item)"></textarea>
      <div class="compose-batch-signals">
        <span class="compose-signal" :class="{ 'is-manual': !item.detected }">{{ sourceLabel(item.detected) }}</span>
        <small class="compose-batch-hint">{{ categoryReason(item, item.category) }}</small>
      </div>
      <details class="compose-batch-more">
        <summary>负面与角色词{{ item.characterPrompts.length ? ' · ' + item.characterPrompts.length + ' 组角色' : '' }}</summary>
        <textarea rows="2" :aria-label="label + ' 负面提示词'" data-batch-field="negative" :maxlength="LIMITS.negative"
          :disabled="disabled" v-model="item.negative" v-bind="invalidAttrs('negative', item)"></textarea>
        <Characters data-batch-characters :characters="item.characterPrompts" :disabled="disabled" />
        <SourceChoice v-if="item.detected && p.hasSource" :item="item" :disabled="disabled" batch />
      </details>
      <small v-if="item.submitted || item.error" role="status">{{ item.submitted ? '已提交' : item.error }}</small>
    </div>
  </section>
</template>
