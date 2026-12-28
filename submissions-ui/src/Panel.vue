<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import { effectiveDisplayName } from '@site/app/account-profile.js';
import Avatar from './Avatar.vue';
import Toolbar from './Toolbar.vue';
import Claims from './Claims.vue';
import ReturnInbox from './ReturnInbox.vue';
import Card from './Card.vue';
import Drawer from './Drawer.vue';

const { uiText } = panelLanguage('mine');
const { p, bridge, refreshStatus, clearFilters, showEntry } = inject('submissions');
const user = computed(() => p.account.user);
// 读取失败后点「重新查询」期间：本机投稿照常显示，没有本机投稿时先不说「暂无投稿」。
const waiting = computed(() => user.value && !p.cloud && !p.cloudError);
</script>

<template>
  <div class="dialog-panel my-submissions-panel">
    <header class="msb-head">
      <div class="msb-head-left">
        <h2 id="mySubmissionsTitle">{{ uiText('我的投稿') }}</h2>
        <span class="msb-identity" data-ms-identity :hidden="!user && !p.account.available" :class="{ 'is-guest': !user }">
          <template v-if="user">
            <Avatar :user="user" />
            <span class="msb-identity-name">{{ effectiveDisplayName(user.displayName, user.uid) || user.emailMasked }}</span>
            <span v-if="user.uid && user.displayName?.trim()" class="msb-identity-sub">#{{ user.uid }}</span>
          </template>
          <template v-else>{{ uiText('未登录') }}</template>
        </span>
      </div>
      <div class="msb-head-right">
        <button v-if="bridge.openSubmit" type="button" class="ui-press msb-new-btn" data-ms-new-submit
          @click="bridge.openSubmit($event.currentTarget)">{{ uiText('＋ 投稿') }}</button>
        <button type="button" class="ui-press msb-icon-btn" data-owner-action="refresh" :aria-label="uiText('刷新投稿状态')"
          :title="uiText('刷新投稿状态')" :aria-busy="p.refreshing" :aria-disabled="p.loading || (p.refreshing && !p.slow) || p.claiming || p.busy.size > 0"
          @click="refreshStatus(true)">
          <span v-if="p.refreshing" class="ui-loader" aria-hidden="true"></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
        <button class="ui-press dialog-close" type="button" data-my-submissions-close :aria-label="uiText('关闭')" @click="bridge.close">×</button>
      </div>
    </header>
    <!-- 手机沿用整块 msb-body 滚动，桌面只滚卡片区。 -->
    <div class="msb-body">
      <ReturnInbox v-if="p.active && !p.loading && !p.current" :key="user?.id || 'local'" />
      <Toolbar />
      <Claims />
      <div class="msb-stage">
        <div class="msb-grid-wrap msb-scroll" :inert="Boolean(p.current)">
          <div v-if="p.loading" class="msb-loading-box" role="status"><span class="ui-loader" aria-hidden="true"></span>{{ uiText('正在读取账号投稿…') }}</div>
          <div v-else class="my-submissions-list">
            <div v-if="p.visible.length" class="msb-grid">
              <Card v-for="item in p.visible" :key="item.row.id" :item="item" />
            </div>
            <aside v-if="p.oldLinks.length" class="my-submissions-footnote">
              <p>{{ uiText('更早的投稿没有管理凭据，不能编辑或撤回。') }}</p>
              <button v-for="link in p.oldLinks" :key="link.id" type="button" class="ui-press"
                :class="{ 'is-published': link.readable }" :data-my-submission-id="link.id"
                :disabled="!link.readable" :aria-busy="p.opening === link.id" @click="showEntry(link.id)">
                {{ link.title }} · {{ link.readable ? uiText('已公开') : uiText('尚未公开') }}
              </button>
            </aside>
            <div v-if="!p.visible.length && !p.oldLinks.length && !waiting" class="my-submissions-empty">
              <h3>{{ p.hasFilter ? uiText('当前筛选下没有投稿') : uiText('暂无投稿记录') }}</h3>
              <button v-if="p.hasFilter" type="button" class="ui-press msb-btn" data-ms-clear-filters @click="clearFilters">{{ uiText('查看全部') }}</button>
              <template v-else>
                <p>{{ uiText('提交投稿后，作品和审核进度会显示在这里。') }}</p>
                <button v-if="bridge.openSubmit" type="button" class="ui-press msb-btn is-primary" data-ms-new-submit
                  @click="bridge.openSubmit($event.currentTarget)">{{ uiText('＋ 投稿') }}</button>
              </template>
            </div>
          </div>
        </div>
        <div id="msbDrawerHost" class="msb-drawer-host" data-drawer-host>
          <Drawer v-if="p.current" :key="p.current.row.id" :item="p.current" />
        </div>
      </div>
    </div>
    <div class="msb-live-bar" :class="{ 'is-empty': !p.message }">
      <span data-owner-message role="status" aria-live="polite" :class="p.message && p.tone ? 'is-' + p.tone : ''">{{ p.message }}</span>
    </div>
  </div>
</template>
