<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, nextTick, onScopeDispose, ref, shallowRef } from 'vue';
import { isAccountPreview, useAccount } from './context.js';
import ActionButton from './ActionButton.vue';
import EmailCode from './EmailCode.vue';
import LogoutGuard from './LogoutGuard.vue';

const { uiText } = panelLanguage('account');
const MAIN_ACCOUNT_URL = 'https://novelai.quicktagcloud.com/';
const host = useAccount();
const preview = isAccountPreview();
const { model } = host;
const account = host.capture();
const expanded = ref(false), emailForm = ref(null);
const redirect = ref(false), mainLink = ref(null);
const onMain = computed(() => redirect.value || model.value.user?.deleteAccountUrl === MAIN_ACCOUNT_URL);
const withdraw = ref(false), busy = ref(false);
const all = ref(false), guard = shallowRef(null);
let active = true;
onScopeDispose(() => { active = false; });

function toggleEmail() {
  expanded.value = !expanded.value;
  if (expanded.value) nextTick(() => emailForm.value?.focus());
}

function switchToMain() {
  redirect.value = true;
  nextTick(() => mainLink.value?.focus());
}

async function logout(everywhere) {
  if (busy.value || !account?.current()) return;
  busy.value = true;
  try {
    if (everywhere) await host.logout(uiText('已退出所有设备'), account, { all: true });
    else {
      all.value = false;
      guard.value = await host.requestLogout({ account, current: () => active && host.current() });
    }
  } finally { busy.value = false; }
}
</script>

<template>
  <section v-if="!preview" class="acct-section">
    <div class="acct-section-head">
      <div><h3>{{ uiText('更换绑定邮箱') }}</h3><p>{{ uiText('当前为') }} {{ model.email }}。</p></div>
      <button class="panel-action is-sm" type="button" data-toggle-email :aria-expanded="expanded" aria-controls="accountEmailChange"
        @click="toggleEmail">{{ uiText('更换邮箱') }}</button>
    </div>
    <div class="sec-divider" id="accountEmailChange" data-email-box :hidden="!expanded">
      <EmailCode ref="emailForm" :account="account" :blocked="busy" @busy="busy = $event" />
    </div>
  </section>
  <section class="acct-section">
    <div class="acct-section-head">
      <div><h3>{{ uiText('退出登录') }}</h3><p>{{ uiText('退出后显示游客收藏。已关联的账号收藏保留在本机，重新登录此账号后可查看。「退出所有设备」会立即使全部已登录终端下线。') }}</p></div>
    </div>
    <div class="acct-wrap">
      <button class="panel-action is-sm" type="button" data-logout :disabled="busy" @click="logout(false)">{{ uiText('退出本设备') }}</button>
      <button class="panel-action is-sm" type="button" data-logout-all :disabled="busy" @click="all = true; guard = null">{{ uiText('退出所有设备') }}</button>
    </div>
    <div data-guard-slot>
      <div v-if="all" class="guard-box">
        <b>{{ uiText('确认退出全部设备？') }}</b>
        <span>{{ uiText('其它手机和电脑上的登录态会立即失效，需重新登录。') }}</span>
        <div class="guard-actions">
          <ActionButton class="panel-action is-danger is-sm" data-confirm-all :busy="busy" @click="logout(true)">{{ uiText('确认全部退出') }}</ActionButton>
          <button class="panel-action is-sm" type="button" data-cancel :disabled="busy" @click="all = false">{{ uiText('取消') }}</button>
        </div>
      </div>
      <LogoutGuard v-else-if="guard" v-bind="guard" />
    </div>
  </section>
  <section v-if="preview" class="acct-section">
    <a class="text-link" :href="MAIN_ACCOUNT_URL" target="_blank" rel="noopener">{{ uiText('前往正式站更换邮箱或注销账号 ↗') }}</a>
  </section>
  <section v-else class="acct-section">
    <div class="sec-card is-danger">
      <div class="sec-head">
        <div><h3>{{ uiText('注销账号') }}</h3><p>{{ uiText('永久删除云端账号、云端收藏与历史，操作不可撤销。本机收藏会留在浏览器，退出登录后仍可查看。若合并超限，原游客收藏可在备份面板单独导出。') }}</p></div>
      </div>
      <div class="acct-wrap" data-delete-on-main :hidden="!onMain">
        <a ref="mainLink" class="panel-action is-sm" :href="MAIN_ACCOUNT_URL">{{ uiText('前往正式站登录并注销') }}</a>
      </div>
      <div data-delete-controls :hidden="onMain">
        <label class="acct-withdraw"><input v-model="withdraw" type="checkbox" data-withdraw-submissions :disabled="busy" /><span>{{ uiText('同时撤回该账号下的全部投稿') }}</span></label>
        <p class="inline-hint">{{ uiText('不勾选时，已公开投稿将转为匿名继续留在社区绘集。') }}</p>
        <EmailCode v-if="!onMain" :account="account" deleting :withdraw="withdraw" :blocked="busy" @busy="busy = $event" @redirect="switchToMain" />
      </div>
    </div>
  </section>
</template>
