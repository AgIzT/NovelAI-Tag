// 账号：概况、全部账号（按名称、UID 或邮箱筛选），点进一个账号看名下投稿表、关联投稿、解除关联。

import { S, D, STATUS, VIA, sub } from '../state.js';
import { $, esc, day, when, toast, byline, accountLabel } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { ph } from '../media.js';
import { bus } from '../bus.js';
import * as link from './link-dialog.js';

let loading = false;
let timer = 0;
let controller = null;

/* ---- 全部账号 ---- */

// 筛选词变了从第一页取，「加载更多」接着往后取；新的请求会掐掉还没回来的旧请求。
export async function loadAccounts({ more = false } = {}) {
  const list = D.accounts ||= { q: '', items: [], total: 0, nextOffset: null, loading: false, error: '', loaded: false };
  if (more && (list.nextOffset == null || list.loading)) return;
  const q = more ? list.q : S.accountQ;
  controller?.abort();
  const mine = controller = new AbortController();
  list.loading = true;
  list.error = '';
  bus.render();
  try {
    const data = await v2('accounts', { q, offset: more ? list.items.length : '' }, { signal: mine.signal });
    const seen = new Set(more ? list.items.map(a => a.uid) : []);
    Object.assign(list, { q, items: more ? [...list.items, ...data.items.filter(a => !seen.has(a.uid))] : data.items,
      total: data.total, nextOffset: data.nextOffset, enabled: data.enabled, loaded: true });
  } catch (error) {
    if (error.name === 'AbortError') return;
    list.error = error.message;
  }
  list.loading = false;
  bus.render();
}

/* ---- 单个账号 ---- */

async function lookup(uid) {
  S.accountUid = String(uid ?? '');
  D.account = null;
  S.accountMiss = '';
  loading = true;
  bus.render();
  try {
    const data = await v2('account', { q: S.accountUid });
    if (S.accountUid !== String(uid ?? '')) return;
    D.account = data.account ? { account: data.account, submissions: data.submissions || [] } : null;
    S.accountMiss = data.account ? '' : data.miss || '没有这个账号';
  } catch (error) {
    D.account = null;
    S.accountMiss = `没有查出来：${error.message}`;
  }
  loading = false;
  bus.render();
}

// 正在看的就是这个账号时，重新取一次名下投稿
export function refreshAccount(uid) {
  if (D.account?.account.uid === uid && S.page === 'accounts') lookup(uid);
}

export function openAccount(uid) {
  S.accountUid = String(uid ?? '');
  D.account = null;
  S.accountMiss = '';
  bus.go('accounts');
}

function back() {
  S.accountUid = '';
  D.account = null;
  S.accountMiss = '';
  loading = false;
  bus.render();
  loadAccounts();
  focusSearch();
}

const focusSearch = () => setTimeout(() => $('#accQ')?.focus({ preventScroll: true }), 0);

/* ---- 渲染 ---- */

function strip() {
  const a = D.overview?.accounts;
  if (!a) return '';
  if (!a.enabled) return '<section class="card"><div class="card-body muted">账号功能没有开启。</div></section>';
  return `<section class="card"><div class="card-head"><h2>账号概况</h2></div>
    <div class="overview-strip"><div><b>${a.registered}</b><small>已注册</small></div><div><b>${a.mail.used} / ${a.mail.cap}</b><small>今日发信</small></div>
    <div><b>${a.range ? `${a.range.first} 起` : '—'}</b><small>${a.range ? `正式号段 · 余 ${a.range.remaining}` : '正式号段'}</small></div><div><b>${a.linked}</b><small>已关联投稿</small></div></div></section>`;
}

function listRows(list) {
  if (!list.items.length) {
    if (list.error) return `<div class="empty" style="padding:24px" role="alert">账号没有读出来：${esc(list.error)}<div class="more"><button class="btn" data-act="acc-reload">重试</button></div></div>`;
    if (!list.loaded || list.loading) return '<div class="empty" style="padding:24px" role="status">正在读取…</div>';
    return `<div class="empty" style="padding:24px">${list.q ? '没有匹配的账号。' : '还没有账号。'}</div>`;
  }
  const more = list.nextOffset == null ? ''
    : list.loading ? '<div class="more"><span class="muted" role="status">正在加载…</span></div>'
    : list.error ? `<div class="more"><span class="muted" role="alert">没有加载出来：${esc(list.error)}</span>&nbsp;<button class="btn" data-act="acc-more">重试</button></div>`
    : '<div class="more"><button class="btn" data-act="acc-more">加载更多</button></div>';
  return `<table class="tbl acc-list"><thead><tr><th>UID</th><th>名称</th><th>邮箱</th><th>注册时间</th><th>名下投稿</th><th></th></tr></thead><tbody>
    ${list.items.map(a => `<tr data-acc="${esc(a.uid ?? '')}"><td class="mono">${esc(a.uid ?? '?')}</td>
      <td><a href="#" data-acc="${esc(a.uid ?? '')}" class="${a.named ? '' : 'muted'}">${esc(a.name || '—')}</a></td>
      <td class="muted">${esc(a.emailMasked)}</td><td>${day(a.createdAt)}</td><td>${a.owned ? `${a.owned} 篇` : '<span class="muted">—</span>'}</td>
      <td style="text-align:right">${a.deleting ? '<span class="chip amber dot">注销中</span>' : ''}</td></tr>`).join('')}</tbody></table>${more}`;
}

function renderList() {
  const list = D.accounts || { q: '', items: [], total: 0, nextOffset: null, loaded: false };
  if (list.loaded && list.enabled === false) return '';
  return `<section class="card"><div class="card-head"><h2>全部账号</h2>${list.loaded ? `<span class="muted">共 ${list.total} 个</span>` : ''}</div>
    <div class="card-body">
      <form class="acc-search" data-form="acc" style="margin-bottom:10px"><input class="input" id="accQ" placeholder="名称、UID 或邮箱" autocomplete="off" aria-label="名称、UID 或邮箱" value="${esc(S.accountQ)}"><button class="btn" type="submit">查询</button></form>
      ${listRows(list)}
    </div></section>`;
}

function renderDetail() {
  const found = D.account;
  const a = found?.account;
  const owned = found?.submissions || [];
  const head = '<div><button class="btn sm ghost" data-act="acc-back">← 全部账号</button></div>';
  if (!a) {
    return `${head}<section class="card"><div class="card-body">
      ${loading ? '<p class="muted" style="margin:0" role="status">正在查询…</p>' : ''}
      ${S.accountMiss && !loading ? `<p style="margin:0;color:var(--danger-text)" role="alert">${esc(S.accountMiss)}</p>` : ''}
    </div></section>`;
  }
  return `${head}
    <section class="card acc-card">
      <span class="acc-uid">UID ${esc(a.uid ?? '?')}</span>
      <div><b class="${a.named ? '' : 'muted'}">${esc(a.name || '—')}</b><small>${esc(a.emailMasked)} · 注册于 ${day(a.createdAt)}</small></div>
      <span class="chip ${a.deleting ? 'amber' : 'green'} dot">${a.deleting ? '注销中' : '正常'}</span>
      <button class="btn primary" data-act="link-account" ${a.deleting ? 'disabled title="账号正在注销，不能关联"' : ''}>关联投稿</button>
    </section>
    <section class="card"><div class="card-head"><h2>名下投稿</h2><span class="muted">${owned.length} 篇</span></div>
      <div class="card-body">${owned.length ? `<table class="tbl"><thead><tr><th></th><th>标题</th><th>状态</th><th>关联方式</th><th>关联时间</th><th></th></tr></thead><tbody>
        ${owned.map(s => {
          const purged = s.status === 'purged';
          const title = purged ? `已永久删除的投稿（${s.id.slice(0, 8)}）` : s.title;
          return `<tr><td>${purged ? ph(null) : ph(s.cover)}</td>
          <td>${purged ? esc(title) : `<a href="#" data-open="${esc(s.id)}">${esc(title)}</a>`}<br><small class="muted">${purged ? '' : `${esc(byline(s))} · 投稿于 ${day(s.createdAt)}`}</small></td>
          <td>${purged ? '已永久删除' : STATUS[s.status] || esc(s.status)}${s.withdrawnAt ? ' · 已撤回' : ''}</td>
          <td><span class="chip ${s.via === 'admin' ? 'accent' : ''}">${esc(VIA[s.via] || s.via)}</span></td><td>${s.linkedAt ? when(s.linkedAt) : '—'}</td>
          <td style="text-align:right"><button class="btn sm danger" data-act="unlink" data-id="${esc(s.id)}" ${a.deleting ? 'disabled title="账号正在注销，等注销处理完再改"' : ''}>解除关联</button></td></tr>`;
        }).join('')}</tbody></table>`
        : '<div class="empty" style="padding:24px">没有关联的投稿。</div>'}</div></section>`;
}

function render(root) {
  const detail = Boolean(S.accountUid);
  root.innerHTML = `<div class="stack">${strip()}${detail ? renderDetail() : renderList()}</div>`;
}

/* ---- 操作 ---- */

function unlink(id) {
  const found = D.account;
  const a = found?.account;
  const row = found?.submissions.find(one => one.id === id);
  if (!a || !row) return;
  const title = row.status === 'purged' ? `已永久删除的投稿（${id.slice(0, 8)}）` : row.title;
  if (!confirm(`解除「${title}」和 ${accountLabel(a)} 的关联？\n解除后作者不能再从账号修改或撤回这篇；投稿状态不变。`)) return;
  const index = found.submissions.indexOf(row);
  const item = sub(id);
  const owner = item?.owner;
  const counts = D.overview?.accounts;
  save(`解除「${title}」的关联`, {
    ids: [id],
    apply: () => {
      found.submissions = found.submissions.filter(one => one !== row);
      if (item) item.owner = null;
      if (counts?.enabled) counts.linked = Math.max(0, counts.linked - 1);
    },
    revert: () => {
      if (!found.submissions.includes(row)) found.submissions.splice(index, 0, row);
      if (item) item.owner = owner;
      if (counts?.enabled) counts.linked += 1;
    },
    request: () => v2Post('unlink', { uid: a.uid, id }),
    done: () => {},
  });
  toast(`已解除「${title}」的关联`);
  bus.render();
}

function click(event) {
  const pick = event.target.closest('[data-acc]');
  if (pick && !S.accountUid) {
    event.preventDefault();
    if (pick.dataset.acc) lookup(pick.dataset.acc);
    return true;
  }
  const t = event.target.closest('[data-act]');
  if (!t) return false;
  switch (t.dataset.act) {
    case 'acc-back': back(); return true;
    case 'acc-more': loadAccounts({ more: true }); return true;
    case 'acc-reload': loadAccounts(); return true;
    case 'unlink': unlink(t.dataset.id); return true;
    case 'link-account': if (D.account) link.open('account', D.account.account.uid); return true;
    default: return false;
  }
}

function input(event) {
  if (event.target.id !== 'accQ') return false;
  S.accountQ = event.target.value.trim();
  clearTimeout(timer);
  timer = setTimeout(() => loadAccounts(), 250);
  return true;
}

// 回车立即查；只剩一个账号时直接打开它（照 UID 或邮箱查人时少点一下）。
async function searchNow(q) {
  clearTimeout(timer);
  S.accountQ = q;
  await loadAccounts();
  const list = D.accounts;
  if (q && S.accountQ === q && !S.accountUid && list?.q === q && list.total === 1 && list.items.length === 1) lookup(list.items[0].uid);
}

function submit(event) {
  if (event.target.dataset.form !== 'acc') return false;
  searchNow($('#accQ').value.trim());
  return true;
}

export default {
  title: '账号',
  load: () => {
    bus.refreshOverview();
    if (S.accountUid) lookup(S.accountUid);
    else {
      loadAccounts();
      if (document.activeElement === document.body) focusSearch();
    }
  },
  render,
  click,
  input,
  submit,
};
