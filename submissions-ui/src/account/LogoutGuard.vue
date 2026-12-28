<script setup>
import { panelLanguage } from '../panel-language.js';
import { onScopeDispose, ref } from 'vue';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';
import DialogHead from './DialogHead.vue';

const { uiText, uiMsg } = panelLanguage('account');
const { account, pending, noteWarning, standalone } = defineProps({
  account: Object, pending: Number, noteWarning: String, standalone: Boolean,
});
const host = useAccount();
const error = ref(''), working = ref('');
let active = true;
onScopeDispose(() => { active = false; });

async function logout(syncFirst) {
  if (working.value || !account.current()) return;
  working.value = syncFirst ? 'sync' : 'direct';
  error.value = '';
  try {
    if (syncFirst) {
      await host.sync.syncNow();
      if (!active || !host.current() || !account.current()) return;
      const left = await host.sync.pendingCount();
      if (!active || !host.current() || !account.current()) return;
      const status = host.sync.status();
      if (left || status.state === 'error') {
        error.value = status.error?.message || (uiText('还有') + ' ') + left + (' ' + uiText('项没同步上去，过一会儿重试'));
        return;
      }
      await host.logout(status.error?.code === 'LONG_NOTE' ? uiText('已退出登录，超长备注保留在本地') : uiText('已同步并退出登录'), account);
    } else await host.logout(uiText('已退出登录，未同步改动保留在本地'), account);
  } catch (failure) {
    error.value = failure.message;
  } finally { working.value = ''; }
}
</script>

<template>
  <DialogHead v-if="standalone" id="accountLogoutTitle" :title="uiText('退出前确认')" />
  <div :class="{ 'acct-modal-body': standalone }" :style="standalone ? { paddingTop: '6px' } : undefined" :data-guard="standalone ? '' : undefined">
    <div class="guard-box">
      <b>{{ pending ? uiMsg('还有 {0} 项收藏改动未同步到云端', pending) : uiText('超长备注仅保留在本机') }}</b>
      <span v-if="pending">{{ uiMsg('直接退出时，这 {0} 项仍留在本机，重新登录此账号后继续同步。', pending) }}</span>
      <span v-if="noteWarning">{{ noteWarning }}{{ uiText('。在此浏览器重新登录此账号后可查看。') }}</span>
      <div class="guard-actions">
        <ActionButton v-if="pending" class="panel-action is-primary is-sm" data-sync-out :disabled="!!working" :busy="working === 'sync'" @click="logout(true)">{{ uiText('先同步再退出') }}</ActionButton>
        <ActionButton class="panel-action is-sm" data-just-out :disabled="!!working" :busy="working === 'direct'" @click="logout(false)">{{ uiText('直接退出') }}</ActionButton>
      </div>
      <p class="inline-error" role="alert" data-guard-error :hidden="!error">{{ error }}</p>
    </div>
  </div>
</template>
