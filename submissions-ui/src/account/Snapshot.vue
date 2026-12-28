<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { toast } from '@site/app/feedback.js';
import { librarySnapshot } from '@site/app/favorites-library-store.js';
import { createLibraryBackup, parseLibraryBackup, previewLibraryRestore } from '@site/app/favorites-library-core.js';
import { favoritesBackupScope, restoreLibraryFavorites } from '@site/app/favorites-backup-store.js';
import { emitFavoritesChanged } from '@site/app/favorites-backup.js';
import { useAccount } from './context.js';
import ActionButton from './ActionButton.vue';

const { uiText, uiMsg } = panelLanguage('account');
const { snapshot, account } = defineProps({ snapshot: Object, account: Object });
const host = useAccount();
const codexes = host.codexes();
const scope = favoritesBackupScope();
const linked = host.sync.isLinked(account.id);
const current = () => host.current() && account.current() && scope !== null && scope === favoritesBackupScope();
const back = () => { if (!working.value) host.account('history'); };
const mode = ref('merge');
const replace = computed(() => mode.value === 'replace');
const loading = ref(false), working = ref(false);
const error = ref('');
const review = shallowRef(null);
let backup;
const plan = computed(() => review.value?.plans[mode.value]);
const stats = computed(() => plan.value?.stats.all);
const warning = ref(null);
const destructive = computed(() => replace.value && plan.value?.changes.destructive);
watch(destructive, selected => {
  if (selected) warning.value?.scrollIntoView({ block: 'nearest' });
}, { flush: 'post' });
const details = computed(() => {
  const changes = plan.value?.changes;
  if (!changes) return [];
  return [[uiText('备注'), changes.notes], [uiText('收藏夹'), changes.folders], [uiText('归属'), changes.memberships]]
    .map(([name, group]) => {
      const text = [group.added && (uiText('新增') + ' ') + group.added, group.removed && (uiText('移除') + ' ') + group.removed,
        group.changed && (uiText('更新') + ' ') + group.changed].filter(Boolean);
      return text.length ? name + ' ' + text.join('、') + (' ' + uiText('项')) : '';
    }).filter(Boolean);
});
const message = computed(() => error.value || review.value?.errors[mode.value]?.message);
const change = computed(() => {
  if (!stats.value) return '';
  const { added, removed } = stats.value;
  return [removed && (uiText('删去') + ' ') + removed + (' ' + uiText('条')), added && (uiText('补回') + ' ') + added + (' ' + uiText('条'))].filter(Boolean).join(' · ')
    || (details.value.length ? uiText('条目数量不变') : uiText('条目不变'));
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
    if (current()) error.value = failure.message || uiText('读取快照失败');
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
    emitFavoritesChanged(['atlas', 'community']);
    if (!current()) return;
    host.close();
    toast((uiText('已从') + ' ') + snapshot.day + (' ' + uiText('快照恢复')));
    host.sync.syncNow();
  } catch (failure) {
    if (!current()) return;
    if (failure.code === 'REPLACE_PLAN_CHANGED' && failure.details?.current) compare(failure.details.current.library);
    error.value = failure.message || uiText('恢复没完成，重试一次');
  } finally {
    working.value = false;
    host.lock(false);
  }
}
</script>

<template>
  <header class="acct-modal-head">
    <div><h2 id="accountSnapshotTitle">{{ uiMsg('恢复 {0} 快照', snapshot.day) }}</h2>
      <p>{{ uiMsg('{0} 条收藏 · {1} 个收藏夹', snapshot.items, snapshot.folders) }} ·
        {{ linked ? uiText('恢复结果会同步到此账号的其他设备。') : uiText('当前浏览器尚未关联同步，恢复到游客收藏后，退出登录仍可查看。') }}</p>
      <p v-if="linked && host.model.value.status.guestSaved">{{ uiText('游客收藏单独保存在本机，退出登录后可查看和导出。') }}</p></div>
    <button class="acct-modal-close ui-press" type="button" :aria-label="uiText('返回')" data-back :disabled="working" @click="back">×</button>
  </header>
  <div class="acct-modal-body">
    <div data-snap-preview>
      <p v-if="loading" class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>{{ uiText('正在对比当前收藏…') }}</p>
      <dl v-else-if="stats" class="merge-stats snap-compare">
        <div class="merge-stat"><dt>{{ uiText('当前') }}</dt><dd>{{ uiMsg('{0} 条', stats.current) }}</dd><small>{{ uiMsg('{0} 个收藏夹', plan.stats.folders.current) }}</small></div>
        <div class="merge-stat"><dt>{{ snapshot.day }} {{ uiText('快照') }}</dt><dd>{{ uiMsg('{0} 条', stats.incoming) }}</dd><small>{{ uiMsg('{0} 个收藏夹', plan.stats.folders.incoming) }}</small></div>
        <div class="merge-stat is-result"><dt>{{ replace ? uiText('覆盖后') : uiText('合并后') }}</dt><dd>{{ uiMsg('{0} 条', stats.total) }}</dd><small>{{ change }}</small></div>
      </dl>
      <p v-for="detail in details" :key="detail" class="inline-hint" data-snap-change>{{ detail }}</p>
    </div>
    <div class="radio-cards" role="radiogroup" :aria-label="uiText('恢复方式')" @change="review && (error = '')">
      <label class="radio-card">
        <input v-model="mode" type="radio" name="accountSnapMode" value="merge" :disabled="working" />
        <div><b>{{ uiText('合并到当前收藏') }}</b><small>{{ uiText('保留现有收藏，补回条目、夹和归属，合并不同的备注。') }}</small></div>
      </label>
      <label class="radio-card">
        <input v-model="mode" type="radio" name="accountSnapMode" value="replace" :disabled="working" />
        <div><b>{{ uiText('恢复为当天状态（覆盖）') }}</b><small>{{ linked ? uiMsg('以 {0} 的快照替换当前账号收藏，并同步到云端。', snapshot.day) : uiMsg('以 {0} 的快照替换当前浏览器的游客收藏。', snapshot.day) }}</small></div>
      </label>
    </div>
    <div ref="warning" id="accountSnapshotWarning" class="guard-box" data-snap-warn :hidden="!destructive">
      <b v-if="stats?.removed" data-snap-warn-title>{{ uiMsg('覆盖后，当前多出的 {0} 条收藏会被删去', stats.removed) }}</b>
      <b v-else data-snap-warn-title>{{ uiText('覆盖会替换现有收藏信息') }}</b>
      <span>{{ uiText('备注、收藏夹和归属将以快照为准。可以先导出 JSON 留底。') }}</span>
      <div class="guard-actions"><button class="panel-action is-sm" type="button" data-snap-export :disabled="working" @click="host.backup">{{ uiText('导出 JSON') }}</button></div>
    </div>
    <p class="inline-error" role="alert" data-error :hidden="!message">{{ message }}
      <button v-if="!review && !loading" class="text-link" type="button" data-retry @click="load">{{ uiText('重试') }}</button>
    </p>
  </div>
  <footer class="acct-modal-foot">
    <button class="panel-action is-sm" type="button" data-back :disabled="working" @click="back">{{ uiText('返回') }}</button>
    <ActionButton class="panel-action is-sm" :class="replace ? 'is-danger' : 'is-primary'" data-confirm
      :disabled="!plan || loading" :busy="working" :aria-describedby="destructive ? 'accountSnapshotWarning' : undefined" @click="restore">{{ replace ? uiText('覆盖恢复') : uiText('确认恢复') }}</ActionButton>
  </footer>
</template>
