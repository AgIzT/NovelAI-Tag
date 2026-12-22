<script setup>
import { MODEL_GROUPS, modelChoiceLabel } from '@site/community/constants.js';
import { pickModel } from '@site/community/compose-core.js';
defineProps({ item: { type: Object, required: true }, empty: { type: String, default: '不填' } });
</script>

<template>
  <select :value="item.model" @change="pickModel(item, $event.target.value)">
    <option value="">{{ empty }}</option>
    <optgroup v-for="group in MODEL_GROUPS" :key="group.label" :label="group.label">
      <option v-for="model in group.models" :key="model" :value="model">{{ modelChoiceLabel(model) }}</option>
    </optgroup>
  </select>
</template>
