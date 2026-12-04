// 关联法典词条：先选法典（codexes.json），再在这部法典的词条里搜标题；选中写进抽屉草稿的 refEntry，也可以清除。
// 法典文件可能有几十 MB，选到哪部才读哪部，读过的留在内存里。

import { esc } from '../ui.js';
import { fetchDataJson } from '../../data-source.js';
import { bus } from '../bus.js';

const LIMIT = 50;
const P = { open: false, codexId: '', q: '', sel: 0 };
let codexes = null;       // [{ id, title }]
let codexError = '';
let codexLoading = null;
const entries = new Map(); // codexId → { list, error, loading }

export function resetPicker() {
  Object.assign(P, { open: false, q: '', sel: 0 });
}

// 读失败后停在错误提示，等点「重新读取」（清掉 codexError）才再读，免得每次重画都重发
function loadCodexes() {
  if (codexes || codexLoading || codexError) return;
  codexLoading = fetchDataJson('codexes.json').then(list => {
    codexes = (Array.isArray(list) ? list : []).filter(item => item?.id && item.id !== 'community')
      .map(item => ({ id: String(item.id), title: String(item.selectorTitle || item.title || item.id) }));
  }).catch(error => {
    codexError = error.message || '读取失败';
  }).finally(() => {
    codexLoading = null;
    bus.render();
  });
}

function loadEntries(codexId) {
  if (!codexId || entries.has(codexId)) return;
  const slot = { list: null, error: '', loading: true };
  entries.set(codexId, slot);
  fetchDataJson(codexId + '.json').then(data => {
    slot.list = (Array.isArray(data?.entries) ? data.entries : []).filter(entry => entry?.id).map(entry => {
      const path = Array.isArray(entry.path) ? entry.path.join(' › ') : '';
      const title = String(entry.title || entry.id);
      return { id: String(entry.id), title, path, hay: `${title} ${path} ${entry.id}`.toLowerCase() };
    });
  }).catch(error => {
    slot.error = error.message || '读取失败';
    entries.delete(codexId); // 下次重选时再读
    entries.set(codexId + ':failed', slot);
  }).finally(() => {
    slot.loading = false;
    bus.render();
  });
}

const codexTitle = id => codexes?.find(item => item.id === id)?.title || id;

function matches() {
  const slot = entries.get(P.codexId);
  if (!slot?.list) return [];
  const words = P.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const entry of slot.list) {
    if (words.every(word => entry.hay.includes(word))) out.push(entry);
    if (out.length >= LIMIT) break;
  }
  return out;
}

// 抽屉表单里的那一栏
export function refField(ref) {
  if (ref) loadCodexes();
  const current = ref
    ? `<input class="input" readonly value="${esc(`《${codexTitle(ref.codexId)}》${ref.title || ref.entryId}`)}" aria-label="关联法典词条">
       <button class="btn sm" type="button" data-ref="open">更换</button><button class="btn sm ghost" type="button" data-ref="clear">清除</button>`
    : `<input class="input" readonly value="" placeholder="没有关联，不挂返图" aria-label="关联法典词条">
       <button class="btn sm" type="button" data-ref="open">选择词条</button>`;
  return `<div class="field full">关联法典词条<div class="ref-row">${current}</div>${P.open ? picker() : ''}</div>`;
}

function picker() {
  loadCodexes();
  if (codexError) return `<div class="entry-pick"><p class="muted" role="alert">法典目录没有读出来：${esc(codexError)}</p>
    <div><button class="btn sm" type="button" data-ref="retry-codexes">重新读取</button></div></div>`;
  if (!codexes) return '<div class="entry-pick"><p class="muted" role="status">正在读取法典目录…</p></div>';
  const failed = entries.get(P.codexId + ':failed');
  const slot = entries.get(P.codexId);
  let list = '';
  if (!P.codexId) list = '<p class="muted">先选法典。</p>';
  else if (failed && !slot) list = `<p class="muted" role="alert">这部法典没有读出来：${esc(failed.error)}</p><div><button class="btn sm" type="button" data-ref="retry-entries">重新读取</button></div>`;
  else if (!slot?.list) list = '<p class="muted" role="status">正在读取词条…</p>';
  else {
    const found = matches();
    P.sel = Math.min(P.sel, Math.max(0, found.length - 1));
    list = found.length ? `<div class="entry-list" role="listbox">${found.map((entry, index) => `<button type="button" class="${index === P.sel ? 'on' : ''}" data-ref="choose" data-entry="${esc(entry.id)}">
      <span>${esc(entry.title)}</span>${entry.path ? `<small>${esc(entry.path)}</small>` : ''}</button>`).join('')}</div>`
      : '<p class="muted">没有匹配的词条。</p>';
  }
  return `<div class="entry-pick">
    <div class="row"><select class="select" id="entryCodex" aria-label="法典"><option value="">选择法典</option>${codexes.map(item =>
      `<option value="${esc(item.id)}" ${item.id === P.codexId ? 'selected' : ''}>${esc(item.title)}</option>`).join('')}</select>
      <input class="input" id="entryQ" placeholder="搜词条标题或目录" value="${esc(P.q)}" autocomplete="off" ${P.codexId ? '' : 'disabled'}></div>
    ${list}
    <div><button class="btn sm ghost" type="button" data-ref="cancel">收起</button></div></div>`;
}

// 返回 true 表示处理了；choose 时调用 onPick(refEntry)
export function click(event, { onPick, onClear }) {
  const t = event.target.closest('[data-ref]');
  if (!t) return false;
  switch (t.dataset.ref) {
    case 'open': P.open = true; P.sel = 0; break;
    case 'cancel': P.open = false; break;
    case 'clear': P.open = false; onClear(); break;
    case 'retry-codexes': codexError = ''; loadCodexes(); break;
    case 'retry-entries': entries.delete(P.codexId + ':failed'); loadEntries(P.codexId); break;
    case 'choose': {
      const entry = entries.get(P.codexId)?.list?.find(one => one.id === t.dataset.entry);
      if (!entry) break;
      P.open = false;
      onPick({ codexId: P.codexId, entryId: entry.id, title: entry.title });
      break;
    }
  }
  bus.render();
  return true;
}

export function change(event) {
  if (event.target.id !== 'entryCodex') return false;
  P.codexId = event.target.value;
  P.sel = 0;
  entries.delete(P.codexId + ':failed');
  loadEntries(P.codexId);
  bus.render();
  return true;
}

export function input(event) {
  if (event.target.id !== 'entryQ') return false;
  P.q = event.target.value;
  P.sel = 0;
  bus.render();
  return true;
}

// 搜索框里方向键选、回车选中
export function keydown(event, handlers) {
  if (event.target.id !== 'entryQ') return false;
  const found = matches();
  if (event.key === 'ArrowDown') { P.sel = Math.min(found.length - 1, P.sel + 1); bus.render(); }
  else if (event.key === 'ArrowUp') { P.sel = Math.max(0, P.sel - 1); bus.render(); }
  else if (event.key === 'Enter' && found[P.sel]) {
    const entry = found[P.sel];
    P.open = false;
    handlers.onPick({ codexId: P.codexId, entryId: entry.id, title: entry.title });
    bus.render();
  } else return false;
  event.preventDefault();
  return true;
}
