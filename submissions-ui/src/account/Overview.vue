<script setup>
import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import { librarySnapshot, subscribeLibrary } from '@site/app/favorites-library-store.js';
import { lastSyncedLabel } from '@site/app/account-ui-state.js';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';

const host = useAccount();
const { model } = host;
const state = computed(() => model.value.state);
const pending = computed(() => state.value === 'pending' && model.value.status.pending > 0);
const last = computed(() => state.value === 'unlinked' ? '待选择'
  : state.value === 'expired' ? '需重登'
  : !model.value.status.lastSyncedAt ? '尚未完成' : lastSyncedLabel(model.value.status.lastSyncedAt));
const summary = library => ({ items: library.items.length, folders: library.folders.length });
const counts = shallowRef(summary(librarySnapshot()));
onScopeDispose(subscribeLibrary(library => { counts.value = summary(library); }));
const working = ref(false);
const done = ref(false);
let timer;

function syncBadgeText(state) {
  switch (state) {
    case 'synced': return '云端一致';
    case 'syncing': return model.value.status.retryAt ? '等待续传' : '传输中';
    case 'pending': return '待上传';
    case 'partial': return '部分同步';
    case 'unlinked': return '待合并';
    case 'error': return '已中断';
    case 'expired': return '已过期';
    default: return '仅本机';
  }
}

async function syncNow() {
  if (working.value) return;
  clearTimeout(timer);
  done.value = false;
  working.value = true;
  try {
    await host.sync.syncNow();
    if (active && host.current() && host.sync.status().state !== 'error') {
      host.refresh();
      done.value = state.value === 'synced';
      if (done.value) timer = setTimeout(() => { done.value = false; }, 1200);
    }
  } finally { working.value = false; }
}
let active = true;
onScopeDispose(() => { active = false; clearTimeout(timer); });
</script>

<template>
  <section class="acct-sync-console" :class="'is-' + model.tone">
    <div class="acct-sync-console-main">
      <div class="acct-sync-console-lead">
        <span class="sync-matrix-box" :class="'is-' + model.tone" aria-hidden="true"><i class="sync-matrix" :class="'is-' + model.tone"></i></span>
        <div class="acct-sync-console-text">
          <div class="acct-sync-console-title">
            <h3>{{ model.meta.title }}</h3>
            <span class="acct-sync-badge">{{ syncBadgeText(state) }}</span>
          </div>
          <p>{{ state === 'synced' ? '各设备收藏与收藏夹保持一致' : model.meta.sub }}</p>
        </div>
      </div>
      <button v-if="state === 'expired'" class="panel-action is-primary is-sm" type="button" data-relogin @click="host.login()">重新登录</button>
      <button v-else-if="state === 'unlinked'" class="panel-action is-primary is-sm" type="button" data-merge @click="host.connect">选择同步方式</button>
      <ActionButton v-else class="panel-action is-primary is-sm" data-sync :busy="working" :disabled="state === 'syncing'" @click="syncNow">
        {{ working || state === 'syncing' ? '同步中…' : done && state === 'synced' ? '✓ 已更新' : state === 'error' ? '重试同步' : '立即同步' }}
      </ActionButton>
    </div>
    <dl class="acct-telemetry">
      <div class="acct-telemetry-cell"><dt>收藏条目</dt><dd>{{ counts.items }}<small>条</small></dd></div>
      <div class="acct-telemetry-cell"><dt>收藏夹</dt><dd>{{ counts.folders }}<small>个</small></dd></div>
      <div class="acct-telemetry-cell"><dt>{{ pending ? '待上传改动' : state === 'unlinked' ? '同步状态' : '上次同步' }}</dt>
        <dd v-if="pending">{{ model.status.pending }}<small>项</small></dd><dd v-else>{{ last }}</dd></div>
    </dl>
    <div v-if="state === 'error'" class="guard-box">
      <b>同步中断说明</b>
      <span>还没上传的收藏改动仍在当前浏览器里。可以重试同步，或先导出 JSON 备份。</span>
      <div class="guard-actions"><button class="panel-action is-sm" type="button" data-backup @click="host.backup">导出 JSON</button></div>
    </div>
  </section>
  <section class="acct-section">
    <div class="acct-section-head"><div><h3>同步范围</h3></div></div>
    <div class="scope-grid">
      <div class="scope-box is-on"><strong>账号云同步</strong>法典与共创收藏、账号下共创投稿。</div>
      <div class="scope-box is-off"><strong>仅本机</strong>设置、屏蔽词与浏览记录。</div>
    </div>
  </section>
  <section class="acct-section">
    <div class="acct-section-head">
      <div><h3>离线备份与隐私</h3></div>
      <div class="acct-section-actions">
        <button class="panel-action is-sm" type="button" data-backup @click="host.backup">JSON 备份</button>
        <button class="panel-action is-sm" type="button" data-privacy @click="host.privacy(() => host.account('overview'))">隐私说明</button>
      </div>
    </div>
  </section>
</template>
