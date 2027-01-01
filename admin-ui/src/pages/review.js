// 投稿审核。所有入口都从 D.items 读取同一份投稿。仅列表保留顺序和分页位置。
import { S, D, REASONS, PAGE_SIZE, sub, putItems, listKey, listItems } from '../state.js';
import { toast } from '../ui.js';
import { v2 } from '../api.js';
import { pendingSaves, protectRead, writeRevision } from '../queue.js';
import { bus } from '../bus.js';
import * as drawer from './drawer.js';
import * as mergeDialog from './merge-dialog.js';
import { runItemAction, runEdit, runBatch, actionName, readyToReview, styleTarget, chooseDisplay, originalStyle } from './parts.js';
import { loadStyleReviews } from './style-reviews.js';
import { loadAmendments } from './amendments.js';

const BATCH_LIMIT = 100;
let request;
let opening;
export const currentList = () => D.lists.get(listKey());
export const isFocus = () => S.reviewTab === 'pending' && S.reviewMode === 'focus';
export const currentFocus = () => S.page === 'review' && isFocus() ? listItems()[S.cursor] : null;
const selectable = () => listItems().filter(item => !item.mergeLocked);

function cancelList() {
  request?.abort();
  request = null;
}

export function cancelOpen() {
  opening?.abort();
  opening = null;
}

export async function loadList({ more = false, focusId } = {}) {
  const tab = S.reviewTab;
  if (more && (pendingSaves() || (tab === 'styles' ? D.styles.loading :
    currentList()?.nextOffset == null || currentList()?.loading))) return;
  cancelList();
  request = new AbortController();
  const { signal } = request;
  if (tab === 'styles') return loadStyleReviews(signal, { more });
  if (tab === 'amend') return loadAmendments(signal);
  const filter = S.filter;
  if (!currentList()) D.lists.set(listKey(), { ids: [], total: 0, nextOffset: null, loaded: false });
  const list = currentList();
  list.loading = true;
  list.error = '';
  list.moreError = false;
  const changed = protectRead();
  const revision = writeRevision();
  // 处理过的稿已离开本组。仍用原来的偏移会漏掉下一页开头几篇。
  const retained = more ? listItems().map(item => item.id) : [];
  const offset = retained.length;
  try {
    const data = await v2('submissions', { status: tab, category: filter.cat, nsfw: filter.nsfw,
      moderation: tab === 'pending' ? filter.mod : '', flag: tab === 'approved' ? filter.display : '', limit: PAGE_SIZE, offset }, { signal });
    if (signal.aborted) return;
    putItems(data.items.filter(item => !changed(item.id)));
    Object.assign(D.duplicates, data.duplicates || {});
    const fresh = data.items.map(item => item.id);
    // total 已经不含上一页处理掉的稿，保留的 id 必须与请求时的 offset 一致。
    list.ids = more ? [...new Set([...retained, ...fresh])] : fresh;
    Object.assign(list, { total: data.total, nextOffset: data.nextOffset, loaded: true });
    if (data.counts && D.overview && !pendingSaves() && revision === writeRevision()) D.overview.submissions.counts = data.counts;
  } catch (error) {
    if (!signal.aborted) { list.error = error.message; list.moreError = more; }
  } finally {
    if (!signal.aborted) list.loading = false;
  }
  if (!signal.aborted && focusId) focusOrOpen(focusId);
}

function resetPosition() {
  S.cursor = 0;
  S.imgIndex = 0;
  S.selected.clear();
  cancelReject();
}

// 从总览按计数进入分组，清除上一次审核的筛选、选择和未提交的退回理由。
export function openReviewTab(tab) {
  S.filter = { cat: '', nsfw: '', mod: '', display: '' };
  S.reviewTab = tab;
  S.reviewMode = 'grid';
  resetPosition();
  bus.go('review');
}

export function switchTab(tab) {
  cancelOpen();
  S.reviewTab = tab;
  resetPosition();
  loadList();
}

export function switchMode(mode) {
  S.reviewMode = mode;
  S.selected.clear();
  cancelReject();
}

function focusOrOpen(id) {
  const index = listItems().findIndex(item => item.id === id);
  if (index < 0) return drawer.open(id); // 搜索命中还没翻到的待审稿
  S.cursor = index;
  S.imgIndex = 0;
  switchMode('focus');
}

// 搜索、账号、广场和机审共用。只在缺少完整记录时再查一篇，切页时取消旧定位。
export async function openSub(id) {
  cancelOpen();
  if (!sub(id)) {
    opening = new AbortController();
    const { signal } = opening;
    const changed = protectRead();
    try {
      const data = await v2('submission', { id }, { signal });
      if (signal.aborted) return;
      if (!changed(id)) putItems([data.item]);
      Object.assign(D.duplicates, data.duplicates || {});
    } catch (error) {
      if (!signal.aborted && error.status !== 401) toast('没有打开这篇投稿：' + error.message);
      return;
    }
  }
  const item = sub(id);
  if (!item || item.status === 'purged') return;
  const here = S.page === 'review' && S.reviewTab === item.status && listItems().some(one => one.id === id);
  S.selected.clear();
  if (here) {
    if (item.status === 'pending') focusOrOpen(id);
    else drawer.open(id);
    return;
  }
  S.reviewTab = item.status;
  S.filter = { cat: '', nsfw: '', mod: '', display: '' };
  resetPosition();
  if (item.status === 'pending') {
    drawer.close();
    S.reviewMode = 'grid';
    bus.go('review', { focusId: id });
  } else {
    bus.go('review');
    drawer.open(id);
  }
}

export function move(step) {
  const next = S.cursor + step;
  if (next < 0 || next >= listItems().length) return;
  S.cursor = next;
  S.imgIndex = 0;
  cancelReject();
}

export function cancelReject() {
  S.rejectOpen = false;
  S.rejectReason = '';
}

export function decide(action) {
  const s = currentFocus();
  if (!s) return;
  if (action === 'nsfw') return runEdit(s, (s.nsfw ? '取消' : '标记') + ' NSFW「' + s.title + '」', { nsfw: !s.nsfw });
  if (action === 'reject' && !S.rejectOpen) { S.rejectOpen = true; S.rejectReason = ''; return; }
  const reason = action === 'reject' ? S.rejectReason.trim() : '';
  if (action === 'reject' && !reason) return toast('选择或填写退回原因');
  if (action === 'return' && !styleTarget(s)) return;
  const label = action === 'return' || (action === 'approve' && styleTarget(s) && !s.returnOnly)
    ? chooseDisplay(s, action === 'return' || originalStyle(s))
    : runItemAction(s, action, { reason });
  if (!label) return;
  cancelReject();
  S.imgIndex = 0;
  // 点下就入队。不能在离场动画结束后再提交，否则快速连按会重复处理同一篇。
  toast('正在' + label);
}

export function batchDo(action, category = '') {
  const items = selectable().filter(item => S.selected.has(item.id));
  if (!items.length || !readyToReview(items)) return;
  if (action === 'merge') {
    mergeDialog.open(items.map(s => s.id));
    return;
  }
  const n = items.length;
  const label = actionName(action, items[0]);
  if (action === 'purge' && !confirm(`永久删除 ${n} 篇投稿？图片和喜欢记录一并删除，无法恢复。`)) return;
  if (action === 'delete' && !confirm(`删除 ${n} 篇投稿？之后仍可在「已删除」里恢复。`)) return;
  let reason = '';
  if (action === 'reject') {
    reason = (prompt('给这批投稿人的退回原因（作者可见）', REASONS[0]) || '').trim();
    if (!reason) return;
  }
  for (let start = 0; start < n; start += BATCH_LIMIT) {
    runBatch(items.slice(start, start + BATCH_LIMIT), action, { reason, category, status: S.reviewTab });
  }
  S.selected.clear();
  toast(action === 'move' ? `正在移动 ${n} 篇投稿到「${category}」` : `正在${label} ${n} 篇投稿`);
}

const keys = { a: 'approve', f: 'feature', n: 'nsfw', r: 'reject' };
function key(event, k) {
  if (S.reviewTab === 'styles') return;
  if (event.ctrlKey || event.metaKey) {
    if (k === 'a' && !isFocus() && S.reviewTab !== 'amend') {
      event.preventDefault();
      selectable().forEach(item => S.selected.add(item.id));
    }
    return;
  }
  const s = currentFocus();
  if (!s) return;
  if (k === 'j') move(1);
  else if (k === 'k') move(-1);
  else if (event.key === 'ArrowRight' && S.imgIndex < s.images.length - 1) S.imgIndex++;
  else if (event.key === 'ArrowLeft' && S.imgIndex > 0) S.imgIndex--;
  else if (Object.hasOwn(keys, k) && !S.rejectOpen && !event.repeat) {
    event.preventDefault();
    decide(keys[k]);
  }
}

export default { title: '投稿审核', load: loadList, key, unmount: cancelList };
