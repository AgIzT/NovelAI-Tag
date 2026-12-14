// 投稿审核：工具栏（五个状态、筛选），列表模式（勾选、批量条），逐篇模式（大图、机审结论、提示词、参数、所属账号、四个按钮、退回原因框）。
// 「修改」分组：公开稿改了标题、话题标签或创作说明，公开中和修改后并排对比，通过或退回修改。

import { S, D, STATUS, CATS, REASONS, MOD, PAGE_SIZE, sub, putItems, listKey, listItems, cover, catOf } from '../state.js';
import { $, esc, when, toast, byline } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { pendingSaves, save } from '../queue.js';
import { ph, openOriginal } from '../media.js';
import { recheckParams } from '../params-check.js';
import { bus } from '../bus.js';
import * as drawer from './drawer.js';
import * as mergeDialog from './merge-dialog.js';
import { modNote, dupNote, ownerRow, paramsBlock, promptBlocks, runItemAction, runEdit, runBatch, actionName, suggestsNsfwZone } from './parts.js';

const BATCH_LIMIT = 100; // 接口一次最多 100 篇
const AMEND = 'amend';

/* ---- 列表数据 ---- */

const busyIds = () => new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));

// 第一页每次进页面、换分组或筛选都重新取（别处改过状态的稿要出现在新分组里）；「加载更多」接着往后取。
// 还有改动在排队时，取回来的旧状态不覆盖本地那几篇。
export async function loadList({ more = false } = {}) {
  const tab = S.reviewTab;
  if (tab === AMEND) { if (!more) loadAmendments(); return; }
  const filter = { ...S.filter };
  const key = listKey(tab, filter);
  const list = D.lists.get(key) || { ids: [], total: 0, nextOffset: null, loaded: false };
  if (list.loading) return;
  if (more && (list.nextOffset == null || pendingSaves())) return;
  list.loading = true;
  list.error = '';
  D.lists.set(key, list);
  bus.render();
  // 往后取时按本地仍在这个分组里的篇数算起点：点掉的稿已离开服务器上的这个分组，原来的偏移会跳过几篇。
  const offset = more ? listItems(tab).length : 0;
  try {
    const data = await v2('submissions', { status: tab, category: filter.cat, nsfw: filter.nsfw, moderation: tab === 'pending' ? filter.mod : '',
      limit: PAGE_SIZE, offset });
    const busy = busyIds();
    putItems(data.items.filter(item => !busy.has(item.id)));
    Object.assign(D.duplicates, data.duplicates || {});
    const fresh = data.items.map(item => item.id);
    list.ids = more ? [...list.ids, ...fresh.filter(id => !list.ids.includes(id))] : fresh;
    list.total = data.total;
    list.nextOffset = data.nextOffset;
    list.loaded = true;
    if (data.counts && D.overview && !pendingSaves()) D.overview.submissions.counts = data.counts;
  } catch (error) {
    list.error = error.message;
  }
  list.loading = false;
  bus.render();
  if (tab === 'pending' && S.reviewMode === 'focus') recheckParams(currentFocus());
}

const currentList = () => D.lists.get(listKey());

/* ---- 打开某一篇（搜索、账号页、广场运营都走这里） ---- */

export async function openSub(id) {
  let item = sub(id);
  if (!item) {
    try {
      const data = await v2('submission', { id });
      putItems([data.item]);
      Object.assign(D.duplicates, data.duplicates || {});
      item = sub(id);
    } catch (error) {
      toast(`没有打开这篇投稿：${error.message}`);
      return;
    }
  }
  if (item.status === 'pending') {
    S.reviewTab = 'pending';
    S.reviewMode = 'focus';
    S.filter = { cat: '', nsfw: '', mod: '' };
    S.selected.clear();
    S.rejectOpen = false;
    S.imgIndex = 0;
    if (!currentList()?.loaded) await loadList();
    const index = listItems('pending').findIndex(one => one.id === id);
    if (index >= 0) {
      S.cursor = index;
      bus.go('review');
      return;
    }
    // 这篇还不在已取到的待审里，就在详情里看
    bus.go('review');
    drawer.open(id);
    return;
  }
  if (item.status === 'purged') return;
  S.reviewTab = item.status;
  S.selected.clear();
  bus.go('review');
  drawer.open(id);
}

/* ---- 渲染 ---- */

function render(root) {
  const tab = S.reviewTab;
  const list = listItems(tab);
  const focus = tab === 'pending' && S.reviewMode === 'focus';
  const counts = { ...D.overview?.submissions?.counts, [AMEND]: D.overview?.submissions?.amendments };
  const tabs = Object.entries(STATUS);
  tabs.splice(1, 0, [AMEND, '修改']);
  const opt = (name, value, label) => `<option value="${value}" ${S.filter[name] === value ? 'selected' : ''}>${label}</option>`;
  const tabBar = `<div class="tabs" role="tablist">${tabs.map(([key, label]) =>
    `<button class="tab ${key === tab ? 'on' : ''}" data-rtab="${key}">${label}<b>${key === AMEND ? counts[key] || '' : counts[key] ?? ''}</b></button>`).join('')}</div>`;
  if (tab === AMEND) {
    root.innerHTML = `<div class="toolbar">${tabBar}</div><div id="reviewBody"></div>`;
    renderAmendments($('#reviewBody'));
    return;
  }
  root.innerHTML = `
  <div class="toolbar">
    ${tabBar}
    <span class="grow"></span>
    <select class="select" data-filter="cat" aria-label="分类"><option value="">全部分类</option>${CATS.map(cat => opt('cat', cat, esc(cat))).join('')}</select>
    <select class="select" data-filter="nsfw" aria-label="分级"><option value="">全部分级</option>${opt('nsfw', 'sfw', '只看全年龄')}${opt('nsfw', 'nsfw', '只看 NSFW')}</select>
    ${tab === 'pending' ? `<select class="select" data-filter="mod" aria-label="机审结论"><option value="">全部机审结论</option>
      ${opt('mod', 'hold', '机审转人工')}${opt('mod', 'approve', '机审建议通过')}${opt('mod', 'reject', '机审建议退回')}${opt('mod', 'none', '机审还没看')}</select>
      <div class="seg"><button class="${focus ? 'on' : ''}" data-mode="focus">逐篇</button><button class="${focus ? '' : 'on'}" data-mode="grid">列表</button></div>` : ''}
  </div>
  <div id="reviewBody"></div>`;
  const body = $('#reviewBody');
  const state = currentList();
  if (!list.length) {
    if (!state?.loaded || (state.loading && !state.ids.length)) {
      body.innerHTML = state?.error ? errorCard(state.error) : '<div class="card empty" role="status">正在读取…</div>';
    } else if (state.nextOffset != null) {
      body.innerHTML = `<div class="card empty">这一页都处理完了。${moreButton(state)}</div>`;
    } else {
      body.innerHTML = `<div class="card empty">${tab === 'pending' ? '没有待审投稿。' : `没有${STATUS[tab]}的投稿。`}</div>`;
    }
    return;
  }
  if (focus) renderFocus(body, list);
  else renderGrid(body, list, tab, state);
}

const errorCard = error => `<div class="card empty" role="alert">投稿没有读出来：${esc(error)}
  <div class="more"><button class="btn" data-act="list-reload">重新读取</button></div></div>`;

function moreButton(state) {
  if (!state || state.nextOffset == null) return '';
  if (state.loading) return '<div class="more"><span class="muted" role="status">正在加载…</span></div>';
  if (state.error) return `<div class="more"><span class="muted" role="alert">没有加载出来：${esc(state.error)}</span>&nbsp;<button class="btn" data-act="more">重试</button></div>`;
  return `<div class="more"><button class="btn" data-act="more">加载更多</button></div>`;
}

export function currentFocus() {
  if (S.page !== 'review' || S.reviewTab !== 'pending' || S.reviewMode !== 'focus') return null;
  return listItems('pending')[S.cursor] || null;
}

function renderFocus(body, list) {
  S.cursor = Math.max(0, Math.min(S.cursor, list.length - 1));
  const s = list[S.cursor];
  S.imgIndex = Math.max(0, Math.min(S.imgIndex, s.images.length - 1));
  const image = s.images[S.imgIndex];
  const state = currentList();
  const total = Math.max(list.length, (state?.total || 0) - (state ? state.ids.length - list.length : 0));
  const entering = s.id !== S.lastFocusId;
  if (entering) recheckParams(s);
  setTimeout(() => { S.lastFocusId = s.id; });
  // 快到已取到的末尾就接着取
  if (S.cursor >= list.length - 3 && state?.nextOffset != null && !state.loading) setTimeout(() => loadList({ more: true }));
  body.innerHTML = `
  <div class="focus${entering ? ' entering' : ''}">
    <section class="card stage">
      <div class="stage-top"><span class="counter">第 ${S.cursor + 1} / ${total} 篇</span><span class="grow"></span>
        <button class="btn sm ghost" data-act="prev" ${S.cursor ? '' : 'disabled'}>上一篇 <kbd>K</kbd></button>
        <button class="btn sm ghost" data-act="next" ${S.cursor < list.length - 1 ? '' : 'disabled'}>下一篇 <kbd>J</kbd></button>
        <button class="btn sm ghost" data-act="original">原图</button></div>
      <div class="stage-img">${ph(image, { eager: true })}</div>
      ${s.images.length > 1 ? `<div class="thumbs">${s.images.map((one, index) => `<button class="${index === S.imgIndex ? 'on' : ''}" data-img="${index}" aria-label="第 ${index + 1} 张">${ph(one)}</button>`).join('')}</div>` : ''}
    </section>
    <section class="card info">
      <div class="info-scroll" data-keep-scroll="info-${esc(s.id)}">
        <h2>${esc(s.title)}</h2>
        <div class="meta"><span>${esc(byline(s))}</span><span>${when(s.createdAt)}</span><span>${esc(catOf(s))}</span><span>${s.images.length} 张</span></div>
        <div class="chips">${s.nsfw ? '<span class="chip red">NSFW</span>' : '<span class="chip">全年龄</span>'}${(s.tags || []).map(tag => `<span class="chip accent"># ${esc(tag)}</span>`).join('')}</div>
        <div class="block">${modNote(s)}</div>
        ${dupNote(s)}
        ${s.comment ? `<div class="block"><h3>作品说明</h3><div>${esc(s.comment)}</div></div>` : ''}
        ${promptBlocks(s, S.imgIndex)}
        <div class="block"><h3>图里读出的参数</h3>${paramsBlock(s, S.imgIndex)}</div>
        <div class="block"><h3>所属账号</h3>${ownerRow(s)}</div>
        <div class="block"><button class="btn sm ghost" data-act="edit" data-id="${esc(s.id)}">编辑全部字段</button></div>
      </div>
      ${S.rejectOpen ? `<div class="reject-box">
        <div class="field" style="margin-bottom:6px">给投稿人的退回原因</div>
        <div class="reasons">${REASONS.map(reason => `<button class="${S.rejectReason === reason ? 'on' : ''}" data-reason="${esc(reason)}">${esc(reason)}</button>`).join('')}</div>
        <div class="reject-row"><input class="input" id="rejectCustom" maxlength="200" placeholder="或填写具体原因" value="${REASONS.includes(S.rejectReason) ? '' : esc(S.rejectReason)}">
          <button class="btn" data-act="reject-cancel">取消</button><button class="btn danger" data-act="reject-confirm">确认退回</button></div>
      </div>` : ''}
      <div class="actionbar">
        <button class="btn danger" data-act="reject">退回 <kbd>R</kbd></button>
        <button class="btn" data-act="nsfw">${s.nsfw ? '取消 NSFW' : '标为 NSFW'} <kbd>N</kbd></button>
        <span class="grow"></span>
        <button class="btn" data-act="feature">通过并精选 <kbd>F</kbd></button>
        ${suggestsNsfwZone(s) && s.owner ? '<button class="btn" data-act="zone-approve">改投「NSFW 区」并通过</button>' : ''}
        <button class="btn primary" data-act="approve">通过 <kbd>A</kbd></button>
      </div>
    </section>
  </div>`;
}

// 合并出来的套图和被并掉的稿各带一个标签（后端字段见 functions/_lib.js mergeSummary）。
export function mergeChip(s) {
  if (s.merge) return `<span class="chip accent">套图 · ${s.merge.sources.length + 1} 篇合并</span>`;
  if (s.mergedInto) return '<span class="chip">已合并</span>';
  return '';
}

const BATCH = {
  pending: [['approve', '通过'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  approved: [['merge', '合并为套图'], ['unpublish', '下架'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  hidden: [['publish', '恢复上架'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  rejected: [['publish', '公开'], ['move', '移动分类'], ['delete', '删除']],
  deleted: [['restore', '恢复'], ['purge', '永久删除']],
};

function renderGrid(body, list, tab, state) {
  const ids = new Set(list.map(item => item.id));
  for (const id of S.selected) if (!ids.has(id)) S.selected.delete(id);
  const n = S.selected.size;
  body.innerHTML = `<div class="grid">${list.map(s => {
    const mod = tab === 'pending' && MOD[s.moderation?.decision];
    return `
    <div class="tile ${S.selected.has(s.id) ? 'sel' : ''}" data-open="${esc(s.id)}" role="button" tabindex="0">
      <input class="tile-check" type="checkbox" data-check="${esc(s.id)}" ${S.selected.has(s.id) ? 'checked' : ''} aria-label="选择「${esc(s.title)}」">
      ${ph(cover(s))}
      <b>${esc(s.title)}</b><small>${esc(byline(s))} · ${when(s.createdAt)}</small>
      <div class="chips">${mod ? `<span class="chip ${mod[1]}">${mod[0]}</span>` : ''}${suggestsNsfwZone(s) ? '<span class="chip amber">建议改投 NSFW 区</span>' : ''}${tab === 'pending' && s.appeal ? '<span class="chip accent">作者请求复审</span>' : ''}${s.featured ? '<span class="chip accent">精选</span>' : ''}${mergeChip(s)}
        ${s.nsfw ? '<span class="chip red">NSFW</span>' : ''}${s.owner ? '' : (tab === 'approved' ? '<span class="chip">未关联账号</span>' : '')}${s.publicReason && tab === 'rejected' ? `<span class="chip red">${esc(s.publicReason)}</span>` : ''}</div>
    </div>`;
  }).join('')}</div>
  ${moreButton(state)}
  ${n ? `<div class="batchbar"><b>已选 ${n} 篇</b><span class="grow"></span>
    ${BATCH[tab].map(([key, label]) => key === 'move' ? `<select class="select" style="width:auto;height:32px;border-radius:999px" data-batch-move aria-label="移动分类"><option value="">移动分类</option>${CATS.map(cat => `<option>${esc(cat)}</option>`).join('')}</select>`
      : key === 'merge' ? `<button class="btn" data-batch="merge" ${n >= 2 && n <= 6 ? '' : 'disabled title="选 2 到 6 篇"'}>${label}</button>`
      : `<button class="btn ${['delete', 'purge', 'reject'].includes(key) ? 'danger' : ''}" data-batch="${key}">${label}</button>`).join('')}
    <button class="btn ghost" data-act="clear-sel">取消选择</button></div>` : ''}`;
}

/* ---- 动作 ---- */

function move(step) {
  const list = listItems('pending');
  const next = S.cursor + step;
  if (next < 0 || next >= list.length) return;
  S.cursor = next;
  S.imgIndex = 0;
  S.rejectOpen = false;
  bus.render();
}

function decide(action) {
  const s = currentFocus();
  if (!s) return;
  if (action === 'nsfw') {
    runEdit(s, `${s.nsfw ? '取消' : '标记'} NSFW「${s.title}」`, { nsfw: !s.nsfw });
    bus.render();
    return;
  }
  if (action === 'reject' && !S.rejectOpen) { S.rejectOpen = true; S.rejectReason = ''; bus.render(); return; }
  const reason = S.rejectReason.trim();
  if (action === 'reject' && !reason) { toast('选择或填写退回原因'); return; }
  $('.focus')?.classList.add('leaving');
  setTimeout(() => {
    S.rejectOpen = false;
    S.rejectReason = '';
    S.imgIndex = 0;
    const label = runItemAction(s, action, { reason });
    toast('已' + label);
    bus.render();
  }, document.documentElement.classList.contains('motion-off') ? 0 : 140);
}

function selectedItems() {
  return [...S.selected].map(sub).filter(Boolean);
}

function batchDo(action, category = '') {
  const items = selectedItems();
  if (!items.length) return;
  if (action === 'merge') {
    mergeDialog.open(items.map(s => s.id), () => S.selected.clear());
    return;
  }
  const n = items.length;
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
  toast(action === 'move' ? `已移动 ${n} 篇投稿到「${category}」` : `已${actionName(action, items[0])} ${n} 篇投稿`);
  bus.render();
}

function click(event) {
  const t = event.target.closest('[data-rtab],[data-mode],[data-img],[data-reason],[data-batch],[data-act],[data-amend],[data-amend-reason]');
  if (!t) return false;
  const d = t.dataset;
  if (d.amend || d.amendReason !== undefined) return amendClick(t);
  if (d.rtab) {
    S.reviewTab = d.rtab;
    S.selected.clear();
    S.cursor = 0;
    S.rejectOpen = false;
    bus.render();
    loadList();
    return true;
  }
  if (d.mode) { S.reviewMode = d.mode; S.rejectOpen = false; bus.render(); recheckParams(currentFocus()); return true; }
  if (d.img) { S.imgIndex = +d.img; bus.render(); return true; }
  if (d.reason) { S.rejectReason = d.reason; bus.render(); return true; }
  if (d.batch) { batchDo(d.batch); return true; }
  switch (d.act) {
    case 'prev': move(-1); return true;
    case 'next': move(1); return true;
    case 'original': { const s = currentFocus(); if (s) openOriginal(s.images[S.imgIndex], s.title); return true; }
    case 'approve': case 'feature': case 'zone-approve': case 'nsfw': case 'reject': decide(d.act); return true;
    case 'reject-confirm': decide('reject'); return true;
    case 'reject-cancel': S.rejectOpen = false; bus.render(); return true;
    case 'edit': drawer.open(d.id); return true;
    case 'clear-sel': S.selected.clear(); bus.render(); return true;
    case 'more': loadList({ more: true }); return true;
    case 'list-reload': loadList(); return true;
    default: return false;
  }
}

function change(event) {
  const t = event.target;
  if (t.dataset.check) {
    t.checked ? S.selected.add(t.dataset.check) : S.selected.delete(t.dataset.check);
    bus.render();
    return true;
  }
  if (t.dataset.filter) {
    S.filter[t.dataset.filter] = t.value;
    S.cursor = 0;
    S.selected.clear();
    bus.render();
    loadList();
    return true;
  }
  if (t.matches('[data-batch-move]') && t.value) { batchDo('move', t.value); return true; }
  return false;
}

function input(event) {
  if (event.target.id === 'amendRejectCustom') {
    D.amendments.rejectReason = event.target.value;
    bus.render();
    return true;
  }
  if (event.target.id !== 'rejectCustom') return false;
  S.rejectReason = event.target.value;
  bus.render();
  return true;
}

function key(event, k) {
  // 列表模式 Ctrl+A 全选当前分组已显示的投稿
  if ((event.ctrlKey || event.metaKey) && k === 'a') {
    if (S.reviewTab === 'pending' && S.reviewMode === 'focus') return;
    event.preventDefault();
    listItems().forEach(item => S.selected.add(item.id));
    bus.render();
    return;
  }
  if (event.ctrlKey || event.metaKey) return;
  const s = currentFocus();
  if (!s) return;
  if (k === 'j') move(1);
  else if (k === 'k') move(-1);
  else if (event.key === 'ArrowRight' && S.imgIndex < s.images.length - 1) { S.imgIndex++; bus.render(); }
  else if (event.key === 'ArrowLeft' && S.imgIndex > 0) { S.imgIndex--; bus.render(); }
  else if (['a', 'f', 'n', 'r'].includes(k) && !S.rejectOpen) { event.preventDefault(); decide({ a: 'approve', f: 'feature', n: 'nsfw', r: 'reject' }[k]); }
}

/* ---- 修改分组 ---- */

const AMEND_FIELDS = { title: '标题', tags: '话题标签', comment: '创作说明' };
// 机审退回代号 → 后台看的叫法；作者那边只看到固定的一句理由。
const AMEND_CODES = { ads: '广告或联系方式', violence: '暴力恐怖', politics: '政治', sexual: '色情', abuse: '辱骂' };
const AMEND_REASONS = ['标题或说明含站外推广信息', '文字与作品无关', '含不当用语'];

function setAmendCount(n) {
  if (D.overview?.submissions) D.overview.submissions.amendments = Math.max(0, n);
}

async function loadAmendments() {
  const a = D.amendments = { items: [], mode: 'off', rejectId: '', rejectReason: '', ...D.amendments, loading: true, error: '' };
  bus.render();
  try {
    const data = await v2('amendments');
    if (!pendingSaves()) {
      a.items = data.items;
      a.mode = data.mode;
      setAmendCount(data.total);
    }
    a.loaded = true;
  } catch (error) {
    a.error = error.message;
  }
  a.loading = false;
  bus.render();
}

function amendModNote(a) {
  const m = a.moderation;
  const code = m?.decision === 'reject' && AMEND_CODES[m.code] ? ` · ${AMEND_CODES[m.code]}` : '';
  if (a.appeal?.at) {
    return `<div class="note amber"><b>作者请求人工复审</b><br>机审原结论：退回${code}，作者 ${when(a.appeal.at)} 请求人工复审</div>`;
  }
  if (!m?.decision) return '<div class="note plain">机审还没看这份修改。</div>';
  const [label, tone] = MOD[m.decision] || ['机审结论', 'plain'];
  const reasons = Array.isArray(m.reasons) ? m.reasons : [];
  return `<div class="note ${tone}"><b>${label}${code}</b>${reasons.length ? '：' + reasons.map(esc).join('；') : ''}${m.model ? `<br>判定模型：${esc(m.model)}` : ''}</div>`;
}

function amendCard(s) {
  const a = s.amendment;
  const keys = Object.keys(AMEND_FIELDS).filter(key => key in a.fields);
  const value = (source, key) => esc(key === 'tags' ? (source[key] || []).join('、') : source[key] || '');
  const list = D.amendments;
  const rejecting = list.rejectId === s.id;
  const reason = list.rejectReason.trim();
  return `<article class="card amend">
    <header class="amend-head">${ph(cover(s))}<div class="amend-title"><b>${esc(s.title)}</b>
      <small>${esc(byline(s))} · ${esc(catOf(s))} · 修改于 ${when(a.at)}</small></div><span class="grow"></span>
      ${a.appeal ? '<span class="chip accent">作者请求复审</span>' : ''}<span class="chip amber">修改 ${keys.length} 项</span></header>
    <div class="amend-diff"><div class="amend-row amend-row-head"><span></span><span>公开中</span><span>修改后</span></div>
      ${keys.map(key => `<div class="amend-row"><span>${AMEND_FIELDS[key]}</span><div class="old">${value(s, key)}</div><div class="new">${value(a.fields, key)}</div></div>`).join('')}</div>
    ${amendModNote(a)}
    ${rejecting ? `<div class="reject-box amend-reject">
      <div class="field" style="margin-bottom:6px">给作者的退回理由</div>
      <div class="reasons">${AMEND_REASONS.map(one => `<button class="${list.rejectReason === one ? 'on' : ''}" data-amend-reason="${esc(one)}" data-id="${esc(s.id)}">${esc(one)}</button>`).join('')}</div>
      <div class="reject-row"><input class="input" id="amendRejectCustom" maxlength="200" placeholder="或填写具体理由（作者看得到）" value="${AMEND_REASONS.includes(list.rejectReason) ? '' : esc(list.rejectReason)}">
        <button class="btn" data-amend="cancel" data-id="${esc(s.id)}">取消</button><button class="btn danger" data-amend="confirm-reject" data-id="${esc(s.id)}" ${reason ? '' : 'disabled'}>确认退回</button></div>
    </div>` : `<div class="amend-foot"><button class="btn danger" data-amend="reject" data-id="${esc(s.id)}">退回修改</button><span class="grow"></span>
      <button class="btn primary" data-amend="approve" data-id="${esc(s.id)}">通过修改</button></div>`}
  </article>`;
}

function renderAmendments(body) {
  const a = D.amendments;
  if (!a?.loaded) {
    body.innerHTML = a?.error ? errorCard(a.error) : '<div class="card empty" role="status">正在读取…</div>';
    return;
  }
  body.innerHTML = a.items.length ? `<div class="amend-list">${a.items.map(amendCard).join('')}</div>`
    : `<div class="card empty">没有待审核的修改。</div>`;
}

function decideAmend(item, decision, reason = '') {
  const a = D.amendments;
  const verb = decision === 'approve' ? '通过' : '退回';
  const index = a.items.indexOf(item);
  save(`${verb}「${item.title}」的修改`, {
    ids: [item.id],
    apply: () => { a.items = a.items.filter(one => one !== item); setAmendCount((D.overview?.submissions?.amendments || 1) - 1); },
    revert: () => {
      if (!a.items.includes(item)) a.items.splice(Math.min(index, a.items.length), 0, item);
      setAmendCount((D.overview?.submissions?.amendments || 0) + 1);
    },
    request: () => v2Post('amendments/' + decision, { id: item.id, amendmentId: item.amendment.id, ...(reason ? { reason } : {}) }),
    done: data => {
      // 公开稿的标题等变了，缓存的那一条作废，下次从服务器取。
      if (decision === 'approve') D.items.delete(item.id);
      if (!pendingSaves()) { a.items = data.items; a.mode = data.mode; setAmendCount(data.total); }
      bus.render();
    },
  });
  a.rejectId = '';
  a.rejectReason = '';
  toast(`已${verb}「${item.title}」的修改`);
  bus.render();
}

function amendClick(t) {
  const a = D.amendments;
  const item = a?.items.find(one => one.id === t.dataset.id);
  if (!item) return true;
  if (t.dataset.amendReason !== undefined) { a.rejectReason = t.dataset.amendReason; bus.render(); return true; }
  switch (t.dataset.amend) {
    case 'approve': decideAmend(item, 'approve'); break;
    case 'reject': a.rejectId = item.id; a.rejectReason = ''; bus.render(); break;
    case 'cancel': a.rejectId = ''; a.rejectReason = ''; bus.render(); break;
    case 'confirm-reject': {
      const reason = a.rejectReason.trim();
      if (!reason) { toast('选择或填写退回理由'); break; }
      decideAmend(item, 'reject', reason);
      break;
    }
  }
  return true;
}

export default {
  title: '投稿审核',
  load: () => loadList(),
  render,
  click,
  change,
  input,
  key,
};
