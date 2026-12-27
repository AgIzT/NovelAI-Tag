<script setup>
import { ref } from 'vue';
import Preview from './Preview.vue';

const props = defineProps({ model: Object, actions: Object });
const text = ref(null);

// 允许同一份文件更正后再次选择。大段迁移文本留在输入框，点击时才取值。
function choose(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  input.value = '';
  if (file) props.actions.importFile(file);
}
</script>

<template>
  <section class="favorites-backup-section" aria-labelledby="favoritesImportTitle">
    <div class="favorites-backup-section-heading">
      <div>
        <h3 id="favoritesImportTitle">从 JSON 恢复</h3>
        <p>选择备份后先预览变更，再决定恢复方式。</p>
      </div>
    </div>
    <label class="favorites-backup-file" for="favoritesImportFile">
      <span aria-hidden="true">＋</span>
      <b>选择 JSON 备份文件</b>
      <small>最大 {{ model.maxFileMB }} MB，仅在浏览器中读取</small>
    </label>
    <input id="favoritesImportFile" class="favorites-backup-file-input" type="file" accept=".json,application/json"
      :disabled="model.busy" @change="choose">

    <details class="favorites-transfer">
      <summary>或用文本粘贴</summary>
      <p>粘贴另一台设备复制出的迁移文本或完整 JSON。超过 2 MB 的 JSON 请用上方文件入口。</p>
      <textarea ref="text" :disabled="model.busy" id="favoritesImportText" rows="4" spellcheck="false" placeholder="NAITAG1.… 或完整 JSON"></textarea>
      <button id="favoritesImportTextBtn" class="panel-action favorites-backup-secondary" type="button"
        :disabled="model.busy" @click="actions.importText(text.value)">从文本检查并恢复</button>
    </details>

    <div id="favoritesImportPreview" class="favorites-import-preview" aria-live="polite" :hidden="!model.hasPreview">
      <h4>恢复预览</h4>
      <div id="favoritesImportSummary" class="favorites-import-summary">
        <Preview v-if="model.preview" :preview="model.preview" :mode="model.mode" :damaged="model.damaged" />
      </div>
    </div>

    <fieldset class="favorites-restore-modes">
      <legend>恢复方式</legend>
      <label>
        <input type="radio" name="favoritesRestoreMode" value="merge" :checked="model.mode === 'merge'"
          :disabled="model.busy || model.damaged" @change="actions.selectMode('merge')">
        <span><b>合并并去重</b><small>保留当前收藏，只加入备份中尚未收藏的内容。</small></span>
      </label>
      <label>
        <input type="radio" name="favoritesRestoreMode" value="replace" :checked="model.mode === 'replace'"
          :disabled="model.busy" @change="actions.selectMode('replace')">
        <span><b>覆盖当前收藏</b><small>{{ model.localEdition ? '用备份替换本地法典收藏。' : '用备份替换当前收藏。' }}</small></span>
      </label>
    </fieldset>
  </section>
</template>
