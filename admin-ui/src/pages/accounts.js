// 账号列表与名下投稿。筛选、详情和退出共用取消逻辑，旧结果不能替换当前选择。
import { ref } from 'vue';
import { S, D, sub } from '../state.js';
import { toast, accountLabel } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { bus } from '../bus.js';

export const loading = ref(false);
let timer;
let controller;
function cancel() {
  clearTimeout(timer);
  controller?.abort();
  loading.value = false;
  if (D.accounts) D.accounts.loading = false;
}

export async function loadAccounts(more = false) {
  D.accounts ??= { q: '', items: [], total: 0, nextOffset: null, loading: false, error: '', loaded: false };
  const list = D.accounts;
  if (more && (list.nextOffset == null || list.loading)) return;
  cancel();
  const q = more ? list.q : S.accountQ.trim();
  controller = new AbortController();
  const { signal } = controller;
  list.loading = true;
  list.more = more;
  list.error = '';
  try {
    const data = await v2('accounts', { q, offset: more ? list.items.length : '' }, { signal });
    if (signal.aborted) return;
    const seen = new Set(list.items.map(a => a.uid));
    const items = more ? [...list.items, ...data.items.filter(a => !seen.has(a.uid))] : data.items;
    Object.assign(list, { q, items, total: data.total, nextOffset: data.nextOffset, enabled: data.enabled, loaded: true });
    return list;
  } catch (error) {
    if (!signal.aborted) list.error = error.message;
  } finally {
    if (!signal.aborted) list.loading = false;
  }
}

export function filterAccounts() {
  cancel();
  timer = setTimeout(loadAccounts, 250);
}

export async function searchNow() {
  const list = await loadAccounts();
  if (list?.q && !S.accountUid && list.total === 1 && list.items.length === 1) lookup(list.items[0].uid);
}

export async function lookup(uid) {
  cancel();
  controller = new AbortController();
  const { signal } = controller;
  S.accountUid = String(uid ?? '');
  D.account = null;
  S.accountMiss = '';
  loading.value = true;
  try {
    const data = await v2('account', { q: S.accountUid }, { signal });
    if (signal.aborted) return;
    D.account = data.account ? { account: data.account, submissions: data.submissions || [] } : null;
    S.accountMiss = data.account ? '' : data.miss || '没有这个账号';
  } catch (error) {
    if (!signal.aborted) S.accountMiss = '没有查出来：' + error.message;
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

export function refreshAccount(uid) {
  if (S.page === 'accounts' && String(uid) === S.accountUid) lookup(uid);
}

export function openAccount(uid) {
  S.accountUid = String(uid ?? '');
  bus.go('accounts');
}

export function back() {
  S.accountUid = S.accountMiss = '';
  D.account = null;
  loadAccounts();
}

export function unlink(id) {
  const found = D.account;
  const a = found?.account;
  const row = found?.submissions.find(one => one.id === id);
  if (!a || a.deleting || !row) return;
  const title = row.status === 'purged' ? `已永久删除的投稿（${id.slice(0, 8)}）` : row.title;
  if (!confirm(`解除「${title}」和 ${accountLabel(a)} 的关联？\n解除后作者不能再从账号修改或撤回这篇；投稿状态不变。`)) return;
  const index = found.submissions.indexOf(row);
  const item = sub(id);
  const owner = item?.owner;
  const body = { uid: a.uid, confirmation: a.confirmation, id };
  const counts = D.overview?.accounts;
  save(`解除「${title}」的关联`, {
    ids: [id],
    apply: () => {
      found.submissions = found.submissions.filter(one => one !== row);
      if (sub(id)) sub(id).owner = null;
      if (counts?.enabled) counts.linked = Math.max(0, counts.linked - 1);
    },
    revert: (error, job) => {
      if (!found.submissions.includes(row)) found.submissions.splice(index, 0, row);
      if (sub(id)) sub(id).owner = owner;
      if (counts?.enabled) counts.linked += 1;
      if (error.uncertain || [404, 409].includes(error.status)) {
        job.stale = true;
        refreshAccount(body.uid);
      }
    },
    request: () => v2Post('unlink', body),
    done: data => {
      const author = data.authors?.[id];
      if (author && sub(id)?.reviewVersion === author.reviewVersion) Object.assign(sub(id), author);
      toast(`已解除「${title}」的关联`);
    },
  });
  toast('正在解除关联');
}

export default {
  title: '账号',
  load() {
    bus.refreshOverview();
    if (S.accountUid) lookup(S.accountUid);
    else loadAccounts();
  },
  unmount: cancel,
};
