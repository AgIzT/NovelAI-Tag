// 账号：概况、按 UID 或邮箱查账号、名下投稿表、解除关联。

import { S, D, STATUS, VIA, sub } from '../state.js';
import { $, esc, day, when, toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { ph } from '../media.js';
import { bus } from '../bus.js';
import * as link from './link-dialog.js';

let loading = false;

export async function lookup(q = S.accountQ) {
  S.accountQ = String(q ?? '').trim();
  if (!S.accountQ) { D.account = null; S.accountMiss = ''; bus.render(); return; }
  loading = true;
  bus.render();
  try {
    const data = await v2('account', { q: S.accountQ });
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
  if (D.account?.account.uid === uid && S.page === 'accounts') lookup(String(uid));
}

export function openAccount(uid) {
  S.accountQ = String(uid ?? '');
  D.account = null;
  S.accountMiss = '';
  bus.go('accounts');
}

function strip() {
  const a = D.overview?.accounts;
  if (!a) return '';
  if (!a.enabled) return '<section class="card"><div class="card-body muted">账号功能没有开启。</div></section>';
  return `<section class="card"><div class="card-head"><h2>账号概况</h2></div>
    <div class="overview-strip"><div><b>${a.registered}</b><small>已注册</small></div><div><b>${a.mail.used} / ${a.mail.cap}</b><small>今日发信</small></div>
    <div><b>${a.range ? `${a.range.first} 起` : '—'}</b><small>${a.range ? `正式号段 · 余 ${a.range.remaining}` : '正式号段'}</small></div><div><b>${a.linked}</b><small>已关联投稿</small></div></div></section>`;
}

function render(root) {
  const found = D.account;
  const a = found?.account;
  const owned = found?.submissions || [];
  root.innerHTML = `
  <div class="stack">
    ${strip()}
    <section class="card"><div class="card-body">
      <form class="acc-search" data-form="acc"><input class="input" id="accQ" placeholder="UID 或邮箱" autocomplete="off" aria-label="UID 或邮箱" value="${esc(S.accountQ)}"><button class="btn primary" type="submit">查询</button></form>
      ${loading ? '<p class="muted" style="margin:10px 0 0" role="status">正在查询…</p>' : ''}
      ${S.accountMiss && !loading ? `<p style="margin:10px 0 0;color:var(--danger-text)" role="alert">${esc(S.accountMiss)}</p>` : ''}
    </div></section>
    ${a ? `
    <section class="card acc-card">
      <span class="acc-uid">UID ${esc(a.uid ?? '?')}</span>
      <div><b>${esc(a.emailMasked)}</b><small>注册于 ${day(a.createdAt)}</small></div>
      <span class="chip ${a.deleting ? 'amber' : 'green'} dot">${a.deleting ? '注销中' : '正常'}</span>
      <button class="btn primary" data-act="link-account" ${a.deleting ? 'disabled title="账号正在注销，不能关联"' : ''}>关联投稿</button>
    </section>
    <section class="card"><div class="card-head"><h2>名下投稿</h2><span class="muted">${owned.length} 篇</span></div>
      <div class="card-body">${owned.length ? `<table class="tbl"><thead><tr><th></th><th>标题</th><th>状态</th><th>关联方式</th><th>关联时间</th><th></th></tr></thead><tbody>
        ${owned.map(s => {
          const purged = s.status === 'purged';
          const title = purged ? `已永久删除的投稿（${s.id.slice(0, 8)}）` : s.title;
          return `<tr><td>${purged ? ph(null) : ph(s.cover)}</td>
          <td>${purged ? esc(title) : `<a href="#" data-open="${esc(s.id)}">${esc(title)}</a>`}<br><small class="muted">${purged ? '' : `${s.submitter ? esc(s.submitter) : '未署名'} · 投稿于 ${day(s.createdAt)}`}</small></td>
          <td>${purged ? '已永久删除' : STATUS[s.status] || esc(s.status)}${s.withdrawnAt ? ' · 已撤回' : ''}</td>
          <td><span class="chip ${s.via === 'admin' ? 'accent' : ''}">${esc(VIA[s.via] || s.via)}</span></td><td>${s.linkedAt ? when(s.linkedAt) : '—'}</td>
          <td style="text-align:right"><button class="btn sm danger" data-act="unlink" data-id="${esc(s.id)}" ${a.deleting ? 'disabled title="账号正在注销，等注销处理完再改"' : ''}>解除关联</button></td></tr>`;
        }).join('')}</tbody></table>`
        : '<div class="empty" style="padding:24px">没有关联的投稿。</div>'}</div></section>` : ''}
  </div>`;
  if (!a && !loading && document.activeElement === document.body) setTimeout(() => $('#accQ')?.focus(), 0);
}

function unlink(id) {
  const found = D.account;
  const a = found?.account;
  const row = found?.submissions.find(one => one.id === id);
  if (!a || !row) return;
  const title = row.status === 'purged' ? `已永久删除的投稿（${id.slice(0, 8)}）` : row.title;
  if (!confirm(`解除「${title}」和 UID ${a.uid} 的关联？\n解除后作者不能再从账号修改或撤回这篇；投稿状态不变。`)) return;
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
  const t = event.target.closest('[data-act]');
  if (!t) return false;
  if (t.dataset.act === 'unlink') { unlink(t.dataset.id); return true; }
  if (t.dataset.act === 'link-account' && D.account) { link.open('account', D.account.account.uid); return true; }
  return false;
}

function submit(event) {
  if (event.target.dataset.form !== 'acc') return false;
  lookup($('#accQ').value);
  return true;
}

export default {
  title: '账号',
  load: () => {
    bus.refreshOverview();
    if (S.accountQ) lookup();
  },
  render,
  click,
  submit,
};
