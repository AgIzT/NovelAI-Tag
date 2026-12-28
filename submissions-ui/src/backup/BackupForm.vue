<script setup>
import { panelLanguage } from '../panel-language.js';
import Pickup from './Pickup.vue';
import ImportSection from './ImportSection.vue';

const { uiText } = panelLanguage('backup');
defineProps({ model: Object, actions: Object });
</script>

<template>
  <Pickup v-if="!model.localEdition" :model="model" :actions="actions" />
  <section class="favorites-backup-section" aria-labelledby="favoritesCurrentTitle">
    <div class="favorites-backup-section-heading">
      <div>
        <h3 id="favoritesCurrentTitle">{{ uiText('当前收藏') }}</h3>
      </div>
      <div class="favorites-backup-heading-actions">
        <button id="favoritesExportTextBtn" class="panel-action favorites-backup-secondary" type="button"
          :disabled="model.busy || model.noTransfer" :data-empty="model.noTransfer ? '1' : '0'" :title="model.emptyTitle"
          @click="actions.copyText($event.currentTarget)">{{ uiText('复制迁移文本') }}</button>
        <button id="favoritesExportBtn" class="panel-action is-primary favorites-backup-primary" type="button"
          :disabled="model.busy || model.empty" :data-empty="model.empty ? '1' : '0'" :title="model.emptyTitle"
          @click="actions.exportJson">{{ model.damaged ? uiText('导出当前原始数据') : uiText('导出 JSON') }}</button>
      </div>
    </div>
    <dl class="favorites-backup-stats">
      <div>
        <dt>{{ uiText('收藏') }}</dt>
        <dd><strong id="favoritesCurrentAtlas">{{ model.count }}</strong><span> {{ uiText('条') }}</span></dd>
      </div>
    </dl>
  </section>
  <section v-for="item in model.guestRecoveries" :key="item.index" class="favorites-backup-section">
    <div class="favorites-backup-section-heading">
      <div>
        <h3>{{ uiText('原游客收藏') }}</h3>
        <p>{{ item.date }} {{ uiText('注销账号时超出合并上限，已单独保留') }} {{ item.items }} {{ uiText('条收藏和') }} {{ item.folders }} {{ uiText('个夹。') }}</p>
      </div>
      <button class="panel-action favorites-backup-secondary" type="button" :disabled="model.busy"
        :id="'favoritesGuestExport' + item.index" @click="actions.exportGuest(item)">{{ uiText('导出游客 JSON') }}</button>
    </div>
  </section>
  <ImportSection :model="model" :actions="actions" />
</template>
