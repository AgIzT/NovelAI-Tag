<script setup>
import { computed, ref, shallowRef } from 'vue';
import { toast } from '@site/app/feedback.js';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';

const props = defineProps({ preview: Object, account: Object });
const { account } = props;
const preview = shallowRef(props.preview);
const host = useAccount();
const { model } = host;
const mode = ref('merge'), working = ref(false), error = ref('');
const cloud = computed(() => mode.value === 'cloud');
const capacity = computed(() => cloud.value ? preview.value.cloudError : preview.value.mergeError);
const percent = computed(() => {
  const progress = model.value.status.progress;
  return progress?.total ? Math.round(100 * progress.done / progress.total) : 0;
});

async function confirm() {
  if (working.value || capacity.value || !account.current()) return;
  working.value = true;
  error.value = '';
  host.lock(true);
  try {
    await host.sync.link({ userId: account.id, mode: mode.value, preview: preview.value });
    if (!host.current() || !account.current()) return;
    const status = host.sync.status();
    if (status.state !== 'idle' || status.rejected || status.pending || status.error) {
      // 关联已成功时，等待续传或重试都在概览显示。不能再次覆盖、清空镜像或提前报完成。
      if (host.sync.isLinked(account.id)) {
        host.account('overview');
        if (status.error?.code === 'LONG_NOTE') toast(status.error.message, '!');
        return;
      }
      throw Error(status.error?.message || '同步没完成，重试一次');
    }
    host.close();
    toast(cloud.value ? '已用云端收藏覆盖本机' : '已完成合并并开启云端同步');
  } catch (failure) {
    if (host.current() && account.current()) {
      if (failure.code === 'REPLACE_PLAN_CHANGED') preview.value = failure.preview;
      error.value = failure.message;
    }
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
        <div><b>合并两端收藏</b><small>把本机收藏、备注、收藏夹和归属上传到此账号。同名夹自动合并。共用设备请先核对来源。</small></div>
      </label>
      <label class="radio-card">
        <input v-model="mode" :disabled="working" type="radio" name="accountMergeMode" value="cloud" />
        <div><b>用云端覆盖本机</b><small>放弃当前浏览器里未同步的 {{ preview.localOnly }} 条收藏。</small></div>
      </label>
    </div>
    <p v-if="capacity" role="alert" class="inline-error">{{ cloud ? '云端收藏' : '合并后' }}{{ capacity.message }}</p>
    <p v-else-if="!cloud && preview.longNotes" role="status">合并后有 {{ preview.longNotes }} 条超长备注仅保存在本机，收藏和归类仍会同步。</p>
    <div class="guard-box" data-replace-warn :hidden="!cloud">
      <b>确认放弃本机独有的 {{ preview.localOnly }} 条收藏？</b>
      <span v-if="preview.changedNotes">另有 {{ preview.changedNotes }} 条重合收藏的本机备注将被替换。</span>
      <span>收藏夹、归类和备注也以云端为准。建议先导出本机 JSON 备份。</span>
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
    <ActionButton class="panel-action" :class="cloud ? 'is-danger' : 'is-primary'" data-confirm :busy="working"
      :disabled="!!capacity" @click="confirm">
      {{ cloud ? '确认用云端覆盖' : '合并并开启同步' }}
    </ActionButton>
  </footer>
</template>
