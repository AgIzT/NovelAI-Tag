<script setup>
import { panelLanguage } from '../panel-language.js';
import { onMounted, onScopeDispose, ref, shallowRef } from 'vue';
import { sizeLabel, snapshotLabel } from '@site/app/account-ui-state.js';
import { useAccount } from './context.js';

const { uiText, uiMsg } = panelLanguage('account');
const host = useAccount();
const account = host.capture();
const snapshots = shallowRef([]);
const loading = ref(false);
const error = ref('');
let active = true;
onScopeDispose(() => { active = false; });

async function load() {
  if (loading.value) return;
  error.value = '';
  loading.value = true;
  try {
    if (!account?.current()) throw Error(uiText('登录账号已变化，请重新打开账号中心。'));
    const rows = await host.sync.listSnapshots();
    if (!active || !host.current()) return;
    if (!account.current()) throw Error(uiText('登录账号已变化，请重新打开账号中心。'));
    snapshots.value = rows;
  } catch (failure) {
    if (active && host.current()) error.value = failure.message;
  } finally { loading.value = false; }
}
onMounted(load);
</script>

<template>
  <section class="acct-section">
    <div class="acct-section-head"><div><h3>{{ uiText('近 7 天云端快照') }}</h3></div></div>
    <div class="snap-list" data-list>
      <p v-if="loading" class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>{{ uiText('正在读取云端历史…') }}</p>
      <p v-else-if="error" class="inline-error" role="alert">{{ error }} <button class="text-link" type="button" data-retry @click="load">{{ uiText('重试') }}</button></p>
      <p v-else-if="!snapshots.length" class="snap-empty">{{ uiText('还没有云端历史。') }}</p>
      <div v-for="(item, i) in snapshots" :key="item.day" class="snap-row">
        <div class="snap-meta">
          <b>{{ item.day }} <span>· {{ snapshotLabel(item) }}</span></b>
          <small>{{ uiMsg('{0} 条收藏 · {1} 个收藏夹', item.items, item.folders) }}{{ item.bytes ? ' · ' + sizeLabel(item.bytes) : '' }}</small>
        </div>
        <button class="panel-action is-sm" type="button" :data-restore="i" @click="host.snapshot(item, account)">{{ uiText('预览恢复') }}</button>
      </div>
    </div>
  </section>
</template>
