<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('backup');
defineProps({ model: Object, actions: Object });
</script>

<template>
  <div class="favorites-backup-feedback">
    <p id="favoritesBackupError" class="favorites-backup-error" role="alert" :hidden="!model.error">{{ model.error }}</p>
    <p id="favoritesBackupStatus" class="favorites-backup-status" role="status" aria-live="polite"
      :hidden="!model.status">{{ model.status }}</p>
  </div>
  <button id="favoritesRestoreBtn" class="panel-action is-primary favorites-backup-primary" type="button"
    :disabled="!model.canRestore" :data-noop="model.noop ? '1' : '0'" :data-mode="model.mode"
    @click="actions.requestRestore">{{ model.hasPreview ? (model.mode === 'replace' ? uiText('覆盖恢复') : uiText('合并恢复')) : uiText('恢复收藏') }}</button>
</template>
