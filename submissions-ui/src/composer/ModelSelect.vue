<script setup>
import { inject } from 'vue';
import { MODEL_GROUPS, modelChoiceLabel } from '@site/community/constants.js';
import { needsModelChoice, pickModel } from '@site/community/compose-core.js';
import ChoiceMenu from './ChoiceMenu.vue';
const props = defineProps({ item: { type: Object, required: true }, label: { type: String, default: '所用模型' } });
const { p, invalidAttrs } = inject('composer');
const groups = MODEL_GROUPS.map(group => ({
  label: group.label, items: group.models.map(value => ({ value, label: modelChoiceLabel(value) })),
}));
function choose(value) {
  pickModel(props.item, value);
  if (p.invalid?.name === 'model' && p.invalid.key === props.item.requestKey && !needsModelChoice(props.item)) {
    p.invalid = null;
    p.error = '';
  }
}
</script>

<template>
  <ChoiceMenu :label="label" :groups="groups" :value="needsModelChoice(item) ? null : item.model"
    placeholder="选择模型" v-bind="invalidAttrs('model', item)" @choose="choose">
    <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">
      <path class="ic-tint" d="m3 7 9-4 9 4-9 4Z"/><path d="m3 7 9-4 9 4-9 4Z M3 12l9 4 9-4 M3 17l9 4 9-4"/>
    </svg>
  </ChoiceMenu>
</template>
