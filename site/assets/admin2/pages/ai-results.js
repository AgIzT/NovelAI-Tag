// 机审结果：「自动处理」档下 AI 自己通过、退回、转人工、改投 NSFW 区的稿一处看；维护者改判过的单列，就是调规则要看的样本。
// 列表按机审时间倒序，一行一篇写全 AI 的理由；点一行在原地开投稿详情，快捷按钮走投稿审核同一个保存队列。

import { S, D, MOD_REJECT, MODERATION_MODES, PAGE_SIZE, REASONS, putItems, sub, cover } from '../state.js';
import { $, esc, when, byline } from '../ui.js';
import { v2 } from '../api.js';
import { pendingSaves } from '../queue.js';
import { ph } from '../media.js';
import { bus } from '../bus.js';
import * as drawer from './drawer.js';
import { judgedBy, runItemAction } from './parts.js';

const VIEWS = [['reject', '自动退回'], ['approve', '自动通过'], ['hold', '转人工'], ['zone', '改投 NSFW 区'], ['overturned', '你改判的']];
const RANGES = [['day', '今天'], ['week', '近 7 天'], ['all', '全部']];
const EMPTY = {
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
async function load({ more = false } = {}) {
  const k = key();
  const list = D.ai.get(k) || { ids: [], total: 0, counts: null, nextOffset: null, loaded: false };
  if (list.loading || (more && list.nextOffset == null)) return;
  list.loading = true;
  list.error = '';
  D.ai.set(k, list);
  bus.render();
  try {
    const data = await v2('ai-results', { view: view(), since: since(range()), limit: PAGE_SIZE, offset: more ? list.ids.length : 0 });
    const busy = new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));
    putItems(data.items.filter(item => !busy.has(item.id)));
    const fresh = data.items.map(item => item.id);
    list.ids = more ? [...list.ids, ...fresh.filter(id => !list.ids.includes(id))] : fresh;
    Object.assign(list, { total: data.total, counts: data.counts, nextOffset: data.nextOffset, loaded: true });
  } catch (error) {
    list.error = error.message;
  }
  list.loading = false;
  bus.render();
}

/* ---- 一行 ---- */

const applied = s => s.moderation?.applied || '';
const aiRejected = s => applied(s) === 'reject' || Boolean(s.appeal?.at);

// 作者请求复审、改投 NSFW 区时，机审在理由最前面多写一句；标题和状态标签已经说了，这里不重复。
const ECHO_REASONS = new Set(['作者请求人工复审', '判为 NSFW，已改投 NSFW 区，等待重新机审']);

// AI 当时怎么判的：退回写类别，转人工写「转人工」，通过写「通过」；理由全写出来。
function verdict(s) {
  const m = s.moderation || {};
  const reasons = (Array.isArray(m.reasons) ? m.reasons : []).filter(reason => !ECHO_REASONS.has(reason)).map(esc);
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
    m.categoryFrom && `分类：${esc(m.categoryFrom)} → ${esc((s.category || [])[0] || '')}`,
    // 改投后又重审过的，标题换成新结论，这里补一行当初改投过。
    s.zoneMovedAt && !head.includes('改投') && `改投过 NSFW 区（${when(s.zoneMovedAt)}）`,
    judgedBy(m).replace(/^<br>/, ''),
  ].filter(Boolean).map(line => `<div>${line}</div>`).join('');
  const body = reasons.length > 1 ? `<ul>${reasons.map(reason => `<li>${reason}</li>`).join('')}</ul>` : reasons.length ? '：' + reasons[0] : '';
  return `<div class="note ${tone} ai-verdict"><b>${head}</b>${body}${extra}</div>`;
}

// 这篇现在怎样了：AI 的结论还作数，还是被维护者改了。
function stateOf(s) {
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

function quick(s) {
  if (s.status === 'rejected' && aiRejected(s)) return `<button class="btn sm" data-ai-act="publish" data-id="${esc(s.id)}">改判公开</button>`;
  const reject = `<button class="btn sm danger" data-ai-act="reject" data-id="${esc(s.id)}">退回</button>`;
  if (s.status === 'approved' && applied(s) === 'approve') return `${reject}<button class="btn sm" data-ai-act="unpublish" data-id="${esc(s.id)}">下架</button>`;
  if (s.status === 'hidden' && applied(s) === 'approve') return reject;
  if (s.status === 'pending') return `<button class="btn sm" data-ai-act="review" data-id="${esc(s.id)}">去审核</button>`;
  return '';
}

function row(s) {
  const [state, tone] = stateOf(s);
  const at = s.moderation?.checkedAt || s.zoneMovedAt || s.updatedAt;
  return `<div class="ai-row" data-ai-open="${esc(s.id)}" role="button" tabindex="0">
    <div class="ai-thumb">${ph(cover(s))}</div>
    <div class="ai-main">
      <div class="ai-head"><b>${esc(s.title)}</b><small>${esc(byline(s))} · 机审 ${when(at)}</small></div>
      ${verdict(s)}
      <div class="chips"><span class="chip ${tone}">${state}</span>${s.nsfw ? '<span class="chip red">NSFW</span>' : ''}${s.owner ? '' : '<span class="chip">未关联账号</span>'}</div>
    </div>
    <div class="ai-act">${quick(s)}</div>
  </div>`;
}

/* ---- 渲染 ---- */

function render(root) {
  const list = D.ai.get(key());
  const counts = list?.counts || {};
  const mode = D.overview?.moderation?.mode;
  const tabs = VIEWS.map(([name, label]) =>
    `<button class="tab ${name === view() ? 'on' : ''}" data-ai-view="${name}">${label}<b>${counts[name] ?? ''}</b></button>`).join('');
  const ranges = RANGES.map(([name, label]) => `<button class="${name === range() ? 'on' : ''}" data-ai-range="${name}">${label}</button>`).join('');
  const items = (list?.ids || []).map(sub).filter(Boolean);
  let body;
  if (list?.error) body = `<div class="card empty" role="alert">没有读到机审结果：${esc(list.error)}</div>`;
  else if (!list?.loaded) body = '<div class="card empty" role="status">正在读取…</div>';
  else if (!items.length) body = `<div class="card empty">${EMPTY[view()]}</div>`;
  else {
    body = `<div class="ai-list">${items.map(row).join('')}</div>
      ${list.nextOffset != null ? `<div class="more">${list.loading ? '<span class="muted" role="status">正在加载…</span>'
        : `<button class="btn" data-ai-more>加载更多（还有 ${list.total - items.length} 篇）</button>`}</div>` : ''}`;
  }
  root.innerHTML = `
  ${mode && mode !== 'enforce' ? `<div class="note plain ai-mode">机审现在是「${esc(MODERATION_MODES[mode] || mode)}」：AI 不会自己通过或退回，这里只有以前的结论。</div>` : ''}
  <div class="toolbar"><div class="tabs" role="tablist">${tabs}</div><span class="grow"></span><div class="seg">${ranges}</div></div>
  ${body}`;
}

/* ---- 动作 ---- */

function act(action, id) {
  const s = sub(id);
  if (!s) return;
  if (action === 'review') { bus.openSub(id); return; }
  let reason = '';
  if (action === 'reject') {
    reason = (prompt('给投稿人的退回原因（作者可见）', REASONS[0]) || '').trim();
    if (!reason) return;
  }
  runItemAction(s, action, { reason });
  bus.render();
}

function click(event) {
  const target = event.target;
  const tab = target.closest('[data-ai-view]');
  if (tab) { S.aiView = tab.dataset.aiView; bus.render(); load(); return; }
  const span = target.closest('[data-ai-range]');
  if (span) { S.aiRange = span.dataset.aiRange; bus.render(); load(); return; }
  if (target.closest('[data-ai-more]')) { if (!pendingSaves()) load({ more: true }); return; }
  const button = target.closest('[data-ai-act]');
  if (button) { act(button.dataset.aiAct, button.dataset.id); return; }
  const open = target.closest('[data-ai-open]');
  if (open) drawer.open(open.dataset.aiOpen);
}

function onKey(event, name) {
  const open = event.target.closest?.('[data-ai-open]');
  if (open && (name === 'enter' || name === ' ')) {
    event.preventDefault();
    drawer.open(open.dataset.aiOpen);
  }
}

export default {
  title: '机审结果',
  load: () => load(),
  render,
  click,
  key: onKey,
};
