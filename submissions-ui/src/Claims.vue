<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import { claimOutcomeLabel } from '@site/community/owner-records.js';

const { uiText } = panelLanguage('mine');
const { p, login, claim, refreshStatus } = inject('submissions');
const warn = computed(() => !p.account.user || Boolean(p.cloudError));
const report = computed(() => p.report.map(row => '《' + (row.title || row.id) + '》' + claimOutcomeLabel(row.status)).join('；'));
</script>

<template>
  <div data-claim-card :class="{ 'is-warn': warn }" :hidden="p.loading || (!warn && p.cloud && !p.slow && !p.pending.length)">
    <template v-if="p.loading"></template>
    <span v-else-if="!p.account.available"><small>{{ uiText('凭据保存在当前浏览器，清理浏览器数据后将无法管理投稿。') }}</small></span>
    <template v-else-if="!p.account.user">
      <span><small v-if="p.receipts.size">{{ uiText('管理凭据保存在当前浏览器。登录后，点「加入账号」就能跨设备管理这些投稿。') }}</small>
        <small v-else>{{ uiText('登录后可查看账号下的投稿。') }}</small></span>
      <button type="button" class="panel-action ui-press" data-claim-action="login" @click="login">{{ uiText('登录') }}</button>
    </template>
    <template v-else-if="p.cloudError || p.slow">
      <span>{{ p.cloudError || (p.cloudPending ? uiText('账号投稿还在读取中，先显示已有记录。') : uiText('部分投稿还在查询中。')) }}</span>
      <button type="button" class="panel-action ui-press" data-claim-action="retry" @click="refreshStatus(true)">{{ uiText('重新查询') }}</button>
    </template>
    <span v-else-if="!p.cloud"><span class="ui-loader" aria-hidden="true"></span>{{ uiText('正在读取账号投稿…') }}</span>
    <template v-else-if="p.pending.length">
      <span><b>{{ uiText('本机有') }} {{ p.pending.length }} {{ uiText('篇投稿未加入账号') }}</b><small>{{ uiText('加入账号后可跨设备管理，公开页面改用账号署名。') }}</small></span>
      <button type="button" class="panel-action ui-press" data-claim-action="claim" :disabled="p.claiming || p.busy.size > 0"
        @click="claim">{{ p.claiming ? uiText('正在加入…') : uiText('加入账号') }}</button>
    </template>
  </div>
  <p data-claim-report role="status" :hidden="!report">{{ report }}</p>
</template>
