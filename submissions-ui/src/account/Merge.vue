<script setup>
import { computed, ref } from 'vue';
import { toast } from '@site/app/feedback.js';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';

const { preview, account } = defineProps({ preview: Object, account: Object });
const host = useAccount();
const { model } = host;
const mode = ref('merge'), working = ref(false), error = ref('');
const cloud = computed(() => mode.value === 'cloud');
const percent = computed(() => {
  const progress = model.value.status.progress;
  return progress?.total ? Math.round(100 * progress.done / progress.total) : 0;
});

async function confirm() {
  if (working.value || !account.current()) return;
  working.value = true;
  error.value = '';
  host.lock(true);
  try {
    await host.sync.link({ userId: account.id, mode: mode.value });
    if (!host.current() || !account.current()) return;
    const status = host.sync.status();
    if (['error', 'signed-out'].includes(status.state)) throw Error(status.error?.message || '同步没完成，重试一次');
    host.close();
    toast(cloud.value ? '已用云端收藏覆盖本机' : '已完成合并并开启云端同步');
  } catch (failure) {
    if (host.current() && account.current()) error.value = failure.message;
  } finally {
    working.value = false;
    host.lock(false);
  }
}
</script>

<template>
  <header class="acct-modal-head">
    <div><h2 id="accountMergeTitle">合并本机与云端收藏</h2><p>账号 <b>{{ model.email }}</b> 的云端与当前浏览器都有收藏，选择同步方式。</p></div>
    <button class="acct-modal-close ui-press" type="button" aria-label="稍后处理" data-dialog-close :disabled="working" @click="host.close">×</button>
  </header>
  <div class="acct-modal-body">
    <dl class="merge-stats">
      <div class="merge-stat"><dt>当前浏览器</dt><dd>{{ preview.local }} 条</dd><small>{{ preview.localFolders }} 个收藏夹</small></div>
      <div class="merge-stat"><dt>云端账号</dt><dd>{{ preview.cloud }} 条</dd><small>{{ preview.cloudFolders }} 个收藏夹</small></div>
      <div class="merge-stat is-result"><dt>合并后预计</dt><dd>{{ preview.merged }} 条</dd><small>{{ preview.mergedFolders }} 个夹 · 重合 {{ preview.overlap }} 条</small></div>
    </dl>
    <div class="radio-cards" role="radiogroup" aria-label="同步方式">
      <label class="radio-card">
        <input v-model="mode" :disabled="working" type="radio" name="accountMergeMode" value="merge" />
        <div><b>合并两端收藏（推荐）</b><small>保留本机与云端全部条目，同名收藏夹自动合并。</small></div>
      </label>
      <label class="radio-card">
        <input v-model="mode" :disabled="working" type="radio" name="accountMergeMode" value="cloud" />
        <div><b>用云端覆盖本机</b><small>放弃当前浏览器里未同步的 {{ preview.localOnly }} 条收藏。</small></div>
      </label>
    </div>
    <div class="guard-box" data-replace-warn :hidden="!cloud">
      <b>确认放弃本机独有的 {{ preview.localOnly }} 条收藏？</b>
      <span>覆盖后本机未上传的条目会被云端列表替换。建议先导出本机 JSON 备份。</span>
    </div>
    <div data-progress :hidden="!working">
      <div class="progress-head"><span>正在分批同步收藏…</span><span data-pct>{{ percent }}%</span></div>
      <div class="progress-track" role="progressbar" aria-label="同步进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent" data-track>
        <div class="progress-fill" data-fill :style="{ width: percent + '%' }"></div>
      </div>
    </div>
    <p class="inline-error" role="alert" data-error :hidden="!error">{{ error }}</p>
  </div>
  <footer class="acct-modal-foot">
    <button class="panel-action is-ghost" type="button" data-export :disabled="working" @click="host.backup">先导出本机 JSON</button>
    <ActionButton class="panel-action" :class="cloud ? 'is-danger' : 'is-primary'" data-confirm :busy="working" @click="confirm">
      {{ cloud ? '确认用云端覆盖' : '合并并开启同步' }}
    </ActionButton>
  </footer>
</template>
