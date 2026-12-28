<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';

const { uiText } = panelLanguage('mine');
const props = defineProps({
  field: { type: String, required: true }, label: { type: String, required: true },
  input: String, placeholder: String, rows: Number, errorId: String,
});
const { p, assessment } = inject('submissions');
const busy = computed(() => p.busy.has(p.drawerId));
const draft = computed(() => p.editor.draft);
const limit = computed(() => p.editor.data.limits[props.field]);
const count = computed(() => props.field === 'tags' ? assessment.value.changes.now.tags.length : draft.value[props.field]?.length);
</script>

<template>
  <div class="sub-field">
    <div class="owner-edit-head">
      <label v-if="input" :for="input">{{ label }}</label>
      <b v-else>{{ label }}</b>
      <i class="owner-edit-mark" :data-mark="field" :hidden="!assessment.changes.fromStart.includes(field)">{{ uiText('已修改') }}</i>
      <span v-if="input" :data-count="field"><span class="owner-edit-count" :class="{ 'is-over': count > limit }">{{ count }}/{{ limit }}</span></span>
    </div>
    <textarea v-if="rows" :id="input" v-model="draft[field]" class="sleek-scroll" :class="{ mono: field !== 'comment' }"
      :rows="rows" :data-field="field" :maxlength="limit" :placeholder="placeholder" :readonly="busy" :aria-describedby="errorId"></textarea>
    <input v-else-if="input" :id="input" v-model="draft[field]" type="text" :data-field="field" :placeholder="placeholder"
      :maxlength="field === 'tags' ? 200 : limit" :readonly="busy" :aria-describedby="errorId">
    <slot />
    <p v-if="errorId" :id="errorId" class="owner-edit-error" :data-error="field">{{ assessment.errors[field] }}</p>
  </div>
</template>
