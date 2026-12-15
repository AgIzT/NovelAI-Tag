// 机审结果：「自动处理」档下 AI 自己通过、退回、转人工、改投 NSFW 区的稿一处看；维护者改判过的单列，就是调规则要看的样本。
// 列表按机审时间倒序，一行一篇写全 AI 的理由；点一行在原地开投稿详情，快捷按钮走投稿审核同一个保存队列。

import { S, D, MOD_REJECT, PAGE_SIZE, REASONS, putItems, sub } from '../state.js';
import { when } from '../ui.js';
import { v2 } from '../api.js';
import { pendingSaves, protectRead } from '../queue.js';
import { bus } from '../bus.js';
import { judgedBy, runItemAction } from './parts.js';

export const VIEWS = [['reject', '自动退回'], ['approve', '自动通过'], ['hold', '转人工'], ['zone', '改投 NSFW 区'], ['overturned', '你改判的']];
export const RANGES = [['day', '今天'], ['week', '近 7 天'], ['all', '全部']];
export const EMPTY = {
  reject: '这段时间没有 AI 自动退回的稿。',
  approve: '这段时间没有 AI 自动通过的稿。',
  hold: '没有等你审的转人工稿。',
  zone: '这段时间没有改投到 NSFW 区的稿。',
  overturned: '这段时间你没有改判 AI 的结论。',
};

const view = () => S.aiView || 'reject';
const range = () => S.aiRange || 'week';
const key = () => `${view()}|${range()}`;

function since(name) {
  if (name === 'all') return 0;
  if (name === 'day') return new Date().setHours(0, 0, 0, 0);
  return Date.now() - 7 * 86400000;
}

/* ---- 数据 ---- */

// 进页面、换分组或换时间都重取第一页；「加载更多」接着往后取。还有改动在排队时，取回来的旧状态不覆盖本地那几篇。
let request;
export const current = () => D.ai.get(key());
export async function load(more = false) {
  if (more && (current()?.nextOffset == null || current()?.loading || pendingSaves())) return;
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  if (!current()) D.ai.set(key(), { ids: [], total: 0, counts: {}, nextOffset: null, loaded: false });
  const list = current();
  const changed = protectRead();
  list.loading = true;
  list.error = '';
  try {
    const data = await v2('ai-results', { view: view(), since: since(range()), limit: PAGE_SIZE, offset: more ? list.ids.length : 0 }, { signal });
    if (signal.aborted) return;
    putItems(data.items.filter(item => !changed(item.id)));
    const ids = data.items.map(item => item.id);
    list.ids = more ? [...new Set([...list.ids, ...ids])] : ids;
    Object.assign(list, { total: data.total, counts: data.counts, nextOffset: data.nextOffset, loaded: true });
  } catch (error) {
    if (!signal.aborted) list.error = error.message;
  } finally {
    if (!signal.aborted) list.loading = false;
  }
}

/* ---- 一行 ---- */

const applied = s => s.moderation?.applied || '';
const aiRejected = s => applied(s) === 'reject' || Boolean(s.appeal?.at);

// 作者请求复审、改投 NSFW 区时，机审在理由最前面多写一句；标题和状态标签已经说了，这里不重复。
const ECHO_REASONS = new Set(['作者请求人工复审', '判为 NSFW，已改投 NSFW 区，等待重新机审']);

// AI 当时怎么判的：退回写类别，转人工写「转人工」，通过写「通过」；理由全写出来。
export function verdict(s) {
  const m = s.moderation || {};
  const reasons = (Array.isArray(m.reasons) ? m.reasons : []).filter(reason => !ECHO_REASONS.has(reason));
  let head;
  let tone;
  if (aiRejected(s)) {
    const code = MOD_REJECT[m.rejectCode] || MOD_REJECT[s.appeal?.rejectCode];
    head = `退回${code ? ' · ' + code : ''}`;
    tone = 'red';
  } else if (applied(s) === 'approve') {
    head = '通过';
    tone = 'green';
  } else if (s.nsfw && s.zoneMovedAt) {
    head = '判为 NSFW，改投 NSFW 区';
    tone = 'amber';
  } else {
    head = m.decision === 'hold' ? '转人工' : '机审结论';
    tone = 'amber';
  }
  const extra = [
    m.categoryFrom && `分类：${m.categoryFrom} → ${s.category?.[0] || ''}`,
    // 改投后又重审过的，标题换成新结论，这里补一行当初改投过。
    s.zoneMovedAt && !head.includes('改投') && `改投过 NSFW 区（${when(s.zoneMovedAt)}）`,
    judgedBy(m),
  ].filter(Boolean);
  return { head, tone, reasons, extra };
}

// 这篇现在怎样了：AI 的结论还作数，还是被维护者改了。
export function stateOf(s) {
  if (s.status === 'pending') return s.appeal?.at ? ['作者请求复审 · 等你审', 'accent'] : ['等你审', 'amber'];
  if (s.status === 'deleted') return [s.withdrawnAt ? '作者已撤回' : '已删除', ''];
  if (s.status === 'approved') return aiRejected(s) ? ['你已改判公开', 'accent'] : ['公开中', 'green'];
  if (s.status === 'rejected') {
    if (applied(s) === 'approve') return ['已被你退回', 'accent'];
    // AI 退回、你改判公开后又退回的：退回时间晚于机审。请求过复审的另算。
    if (!s.appeal?.at && Number(s.rejectedAt) > Number(s.moderation?.checkedAt)) return ['公开后又被你退回', 'accent'];
    return ['仍是退回', 'red'];
  }
  return [applied(s) === 'approve' ? '已被你下架' : '已下架', applied(s) === 'approve' ? 'accent' : ''];
}

export function quick(s) {
  if (s.status === 'rejected' && aiRejected(s)) return [['publish', '改判公开']];
  const reject = ['reject', '退回'];
  if (s.status === 'approved' && applied(s) === 'approve') return [reject, ['unpublish', '下架']];
  if (s.status === 'hidden' && applied(s) === 'approve') return [reject];
  if (s.status === 'pending') return [['review', '去审核']];
  return [];
}

export function act(action, id) {
  const s = sub(id);
  if (!s) return;
  if (action === 'review') { bus.openSub(id); return; }
  let reason = '';
  if (action === 'reject') {
    reason = (prompt('给投稿人的退回原因（作者可见）', REASONS[0]) || '').trim();
    if (!reason) return;
  }
  runItemAction(s, action, { reason });
}

export default { title: '机审结果', load, unmount: () => request?.abort() };
