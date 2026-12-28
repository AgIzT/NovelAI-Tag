<script setup>
import { panelLanguage } from '../panel-language.js';
import { inject, toRaw } from 'vue';

const { uiText } = panelLanguage('compose');
const props = defineProps({ item: { type: Object, required: true }, batch: Boolean, disabled: Boolean });
const { p } = inject('composer');

function use(params) {
  if (!params || props.disabled) return;
  const item = props.item;
  item.prompt = params.prompt || '';
  item.negative = params.negative || '';
  item.characterPrompts = structuredClone(toRaw(params.characterPrompts || []));
}
</script>

<template>
  <div class="compose-param-choice" :hidden="!item.detected || !p.hasSource">
    <button v-for="(label, key) in { source: uiText('带入来源词'), image: uiText('恢复原图词') }" :key="key" type="button"
      class="ui-press" :data-use="batch ? undefined : key" :data-batch-use="batch ? key : undefined"
      :disabled="disabled" @click="use(key === 'source' ? p.context : item.detected)">{{ label }}</button>
  </div>
</template>
