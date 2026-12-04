// 全局搜索：投稿、反馈、账号一起搜。输入停 200ms 后查后端，方向键选，回车打开。

import { S, STATUS, PROGRESS, progressOf } from './state.js';
import { $, esc } from './ui.js';
import { v2 } from './api.js';
import { bus } from './bus.js';

let timer = 0;
let controller = null;
let results = [];
let resultsFor = '';

const input = () => $('#globalSearch');
const pop = () => $('#searchPop');

export function close() {
  pop().hidden = true;
}

function draw() {
  const q = input().value.trim();
  if (!q) { close(); return; }
  if (resultsFor !== q && !results.length) {
    pop().innerHTML = '<div class="none" role="status">正在搜索…</div>';
    pop().hidden = false;
    return;
  }
  S.searchSel = Math.min(S.searchSel, Math.max(0, results.length - 1));
  let last = '';
  let html = '';
  results.forEach((result, index) => {
    if (result.group !== last) { html += `<h4>${result.group}</h4>`; last = result.group; }
    html += `<button class="${index === S.searchSel ? 'on' : ''}" data-sr="${index}">${esc(result.label)}<small>${esc(result.hint)}</small></button>`;
  });
  pop().innerHTML = html || '<div class="none">没有匹配的投稿、反馈或账号。</div>';
  pop().hidden = false;
}

async function run(q) {
  controller?.abort();
  controller = new AbortController();
  try {
    const data = await v2('search', { q }, { signal: controller.signal });
    if (input().value.trim() !== q) return;
    results = [
      ...data.submissions.map(item => ({ group: '投稿', label: item.title || '（没有标题）', hint: STATUS[item.status] || '', go: () => bus.openSub(item.id) })),
      ...data.feedback.map(item => ({ group: '反馈', label: item.description.slice(0, 28) || '（没有正文）', hint: PROGRESS[progressOf(item)][0],
        go: () => bus.openFeedback(item) })),
      ...(data.account ? [{ group: '账号', label: `UID ${data.account.uid ?? '?'}${data.account.named ? ` · ${data.account.name}` : ''} · ${data.account.emailMasked}`,
        hint: data.account.deleting ? '注销中' : '正常', go: () => bus.openAccount(data.account.uid) }] : []),
    ];
    resultsFor = q;
    draw();
  } catch (error) {
    if (error.name === 'AbortError' || error.status === 401) return;
    results = [];
    resultsFor = q;
    pop().innerHTML = `<div class="none" role="alert">搜索失败：${esc(error.message)}</div>`;
    pop().hidden = false;
  }
}

function pick(index) {
  const result = results[index];
  if (!result) return;
  close();
  input().value = '';
  input().blur();
  results = [];
  resultsFor = '';
  result.go();
}

export function click(event) {
  const button = event.target.closest('[data-sr]');
  if (!button) return false;
  pick(+button.dataset.sr);
  return true;
}

export function init() {
  input().addEventListener('input', () => {
    S.searchSel = 0;
    clearTimeout(timer);
    const q = input().value.trim();
    if (!q) { controller?.abort(); results = []; resultsFor = ''; close(); return; }
    draw(); // 新结果回来前先留着上一次的

    timer = setTimeout(() => run(q), 200);
  });
  input().addEventListener('focus', () => { if (input().value.trim()) draw(); });
  input().addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); S.searchSel = Math.min(results.length - 1, S.searchSel + 1); draw(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); S.searchSel = Math.max(0, S.searchSel - 1); draw(); }
    if (event.key === 'Enter') {
      event.preventDefault();
      // 结果还停在上一次输入时，等这次的查完再打开，免得回车打开了旧结果。
      if (resultsFor === input().value.trim()) pick(S.searchSel);
    }
    if (event.key === 'Escape') { input().value = ''; results = []; resultsFor = ''; close(); input().blur(); }
  });
}
