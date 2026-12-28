<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, ref } from 'vue';

const { uiText } = panelLanguage('library');
const props = defineProps({
  mode: String, initial: String, joining: Boolean, save: Function, cancel: Function,
});
const field = ref(null);
const checkedName = ref(props.initial);
const busy = ref(false);
const error = ref('');
const title = computed(() => props.mode === 'create' ? uiText('新建收藏夹')
  : props.mode === 'delete' ? uiText('删除「') + checkedName.value + '」？' : uiText('重命名收藏夹'));
const submitLabel = computed(() => props.mode === 'create' ? (props.joining ? uiText('新建并加入') : uiText('新建'))
  : props.mode === 'delete' ? uiText('删除收藏夹') : uiText('保存'));

async function submit() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await props.save(field.value?.value);
    if (result?.name) checkedName.value = result.name;
    error.value = result?.message || result || '';
    if (error.value) field.value?.focus({ preventScroll: true });
  } finally { busy.value = false; }
}
</script>

<template>
  <h2 id="favoritesDialogTitle" class="settings-title">{{ title }}</h2>
  <form class="favorites-name-form" :aria-busy="busy || undefined" @submit.prevent="submit">
    <p v-if="mode === 'delete'" class="favorites-delete-copy">{{ uiText('收藏的素材会保留。只属于这个夹子的素材会回到「未分类」。') }}</p>
    <template v-else>
      <label class="favorites-field-label" for="favoritesFolderName">{{ uiText('名称') }}</label>
      <input id="favoritesFolderName" ref="field" class="panel-input favorites-input" type="text"
        :placeholder="uiText('收藏夹名称')" :aria-label="uiText('收藏夹名称')" autocomplete="off" :defaultValue="initial">
    </template>
    <p role="alert" class="favorites-error" :hidden="!error">{{ error }}</p>
    <div class="favorites-dialog-footer">
      <button type="button" class="panel-action" @click="cancel">{{ uiText('取消') }}</button>
      <button type="submit" class="panel-action" :class="mode === 'delete' ? 'is-danger' : 'is-primary'"
        :aria-disabled="busy || undefined">{{ submitLabel }}</button>
    </div>
  </form>
</template>
