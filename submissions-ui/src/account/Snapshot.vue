<script setup>
import { computed, onMounted, ref, shallowRef } from 'vue';
import { toast } from '@site/app/feedback.js';
import { librarySnapshot } from '@site/app/favorites-library-store.js';
import { createLibraryBackup, parseLibraryBackup, previewLibraryRestore } from '@site/app/favorites-library-core.js';
import { restoreLibraryFavorites } from '@site/app/favorites-backup-store.js';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';

const { snapshot, account } = defineProps({ snapshot: Object, account: Object });
const host = useAccount();
const codexes = host.codexes();
const current = () => host.current() && account.current();
const back = () => { if (!working.value) host.account('history'); };
const mode = ref('merge');
const replace = computed(() => mode.value === 'replace');
const loading = ref(false), working = ref(false);
const error = ref('');
const review = shallowRef(null);
let backup;
const plan = computed(() => review.value?.plans[mode.value]);
const stats = computed(() => plan.value?.stats.all);
const message = computed(() => error.value || review.value?.errors[mode.value]?.message);
const change = computed(() => {
  if (!stats.value) return '';
  const { added, removed } = stats.value;
  return [removed && '删去 ' + removed + ' 条', added && '补回 ' + added + ' 条'].filter(Boolean).join(' · ') || '条目不变';
});
host.setEscape(back);

function compare(currentLibrary) {
  review.value = previewLibraryRestore({ backup, currentLibrary, codexes });
}

async function load() {
  if (!current() || loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const library = await host.sync.readSnapshot(snapshot.day);
    if (!current()) return;
    backup = parseLibraryBackup(JSON.stringify(createLibraryBackup({ library, codexes })), codexes);
    compare(librarySnapshot());
  } catch (failure) {
    if (current()) error.value = failure.message || '读取快照失败';
  } finally { loading.value = false; }
}
onMounted(load);

async function restore() {
  if (!current() || working.value || !plan.value) return;
  working.value = true;
  host.lock(true);
  error.value = '';
  try {
    // 交给收藏库在写锁内重算。即使只换了一条备注，覆盖范围变了也要重新确认。
    await restoreLibraryFavorites({
      backup, mode: mode.value, codexes, stillCurrent: current,
      expectedReplaceReview: plan.value.replaceReview,
    });
    if (!current()) return;
    host.close();
    toast('已从 ' + snapshot.day + ' 快照恢复');
    host.sync.syncNow();
  } catch (failure) {
    if (!current()) return;
    if (failure.code === 'REPLACE_PLAN_CHANGED' && failure.details?.current) compare(failure.details.current.library);
    error.value = failure.message || '恢复没完成，重试一次';
  } finally {
    working.value = false;
    host.lock(false);
  }
}
</script>

<template>
  <header class="acct-modal-head">
    <div><h2 id="accountSnapshotTitle">恢复 {{ snapshot.day }} 快照</h2>
      <p>{{ snapshot.items }} 条收藏 · {{ snapshot.folders }} 个收藏夹 · 恢复结果会自动同步到全部设备。</p></div>
    <button class="acct-modal-close ui-press" type="button" aria-label="返回" data-back :disabled="working" @click="back">×</button>
  </header>
  <div class="acct-modal-body">
    <div data-snap-preview>
      <p v-if="loading" class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在对比当前收藏…</p>
      <dl v-else-if="stats" class="merge-stats snap-compare">
        <div class="merge-stat"><dt>当前</dt><dd>{{ stats.current }} 条</dd><small>{{ plan.stats.folders.current }} 个收藏夹</small></div>
        <div class="merge-stat"><dt>{{ snapshot.day }} 快照</dt><dd>{{ stats.incoming }} 条</dd><small>{{ plan.stats.folders.incoming }} 个收藏夹</small></div>
        <div class="merge-stat is-result"><dt>{{ replace ? '覆盖后' : '合并后' }}</dt><dd>{{ stats.total }} 条</dd><small>{{ change }}</small></div>
      </dl>
    </div>
    <div class="radio-cards" role="radiogroup" aria-label="恢复方式" @change="review && (error = '')">
      <label class="radio-card">
        <input v-model="mode" type="radio" name="accountSnapMode" value="merge" :disabled="working" />
        <div><b>合并到当前收藏</b><small>保留现有收藏，只补回这份快照里有、现在缺少的条目。</small></div>
      </label>
      <label class="radio-card">
        <input v-model="mode" type="radio" name="accountSnapMode" value="replace" :disabled="working" />
        <div><b>恢复为当天状态（覆盖）</b><small>以 {{ snapshot.day }} 的快照替换当前收藏，并同步到云端。</small></div>
      </label>
    </div>
    <div class="guard-box" data-snap-warn :hidden="!replace || !stats?.removed">
      <b data-snap-warn-title>覆盖后，当前多出的 {{ stats?.removed }} 条收藏会被删去</b>
      <span>可以先导出 JSON 留底。</span>
      <div class="guard-actions"><button class="panel-action is-sm" type="button" data-snap-export :disabled="working" @click="host.backup">导出 JSON</button></div>
    </div>
    <p class="inline-error" role="alert" data-error :hidden="!message">{{ message }}
      <button v-if="!review && !loading" class="text-link" type="button" data-retry @click="load">重试</button>
    </p>
  </div>
  <footer class="acct-modal-foot">
    <button class="panel-action is-sm" type="button" data-back :disabled="working" @click="back">返回</button>
    <ActionButton class="panel-action is-sm" :class="replace ? 'is-danger' : 'is-primary'" data-confirm
      :disabled="!plan || loading" :busy="working" @click="restore">{{ replace ? '覆盖恢复' : '确认恢复' }}</ActionButton>
  </footer>
</template>
