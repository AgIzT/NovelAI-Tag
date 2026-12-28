<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('backup');
defineProps({ model: Object, actions: Object });
</script>

<template>
  <div class="favorites-replace-card">
    <span class="favorites-replace-mark" aria-hidden="true">!</span>
    <h3 id="favoritesReplaceTitle">{{ uiText('确认覆盖当前收藏？') }}</h3>
    <p id="favoritesReplaceMessage">{{ model.confirmation }}</p>
    <p v-if="model.confirmWarning" class="favorites-backup-error" role="alert">{{ model.confirmWarning }}</p>
    <div class="favorites-replace-actions">
      <button id="favoritesReplaceBack" class="panel-action favorites-backup-secondary" type="button"
        :disabled="model.busy" @click="actions.goBack">{{ uiText('返回检查') }}</button>
      <button id="favoritesReplaceConfirmBtn" class="panel-action is-danger favorites-backup-danger" type="button"
        :disabled="model.busy" @click="actions.confirm">{{ uiText('确认覆盖') }}</button>
    </div>
  </div>
</template>
