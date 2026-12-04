// 关联对话框：从账号进（挑投稿）或从投稿进（找账号），两步：选择 → 确认。

import { D, STATUS, sub, cover } from '../state.js';
import { $, esc, day, toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { ph, hydrateImages } from '../media.js';
import { bus } from '../bus.js';
import { refreshAccount } from './accounts.js';

const LIMIT = 50; // 接口一次最多关联 50 篇
const L = { active: false, from: '', account: null, subId: null, picked: new Map(), q: '', step: 1, accQ: '', accMiss: '', accOwned: 0,
  candidates: [], loading: false, error: '', searching: false };
let timer = 0;
let controller = null;

const dlg = () => $('#dlg');

const brief = s => ({ id: s.id, title: s.title, submitter: s.submitter, authorUrl: s.authorUrl, createdAt: s.createdAt, status: s.status,
  cover: s.cover || cover(s), owner: s.owner || null });

export function open(from, key) {
  Object.assign(L, { active: true, from, account: null, subId: from === 'sub' ? key : null, picked: new Map(), q: '', step: 1,
    accQ: '', accMiss: '', accOwned: 0, candidates: [], loading: false, error: '', searching: false });
  if (from === 'account') {
    L.account = D.account?.account?.uid === key ? D.account.account : null;
    if (!L.account) return;
    loadCandidates();
  } else {
    const s = sub(key);
    if (!s) return;
    L.picked.set(s.id, brief(s));
  }
  render();
  dlg().className = 'link';
  dlg().showModal();
  dlg().querySelector('#linkQ, #linkAccQ')?.focus();
  dlg().addEventListener('close', () => { L.active = false; controller?.abort(); }, { once: true });
}

async function loadCandidates() {
  controller?.abort();
  controller = new AbortController();
  L.searching = true;
  L.error = '';
  render();
  try {
    const data = await v2('link-candidates', { q: L.q.trim() }, { signal: controller.signal });
    L.candidates = data.items;
  } catch (error) {
    if (error.name === 'AbortError') return;
    L.error = error.message;
  }
  L.searching = false;
  render();
}

async function findAccount() {
  L.accQ = $('#linkAccQ').value.trim();
  L.loading = true;
  L.accMiss = '';
  render();
  try {
    const data = await v2('account', { q: L.accQ });
    L.account = data.account || null;
    L.accOwned = (data.submissions || []).length;
    L.accMiss = data.account ? (data.account.deleting ? '账号正在注销，不能关联' : '') : data.miss || '没有这个 UID 或邮箱的账号';
  } catch (error) {
    L.account = null;
    L.accMiss = `没有查出来：${error.message}`;
  }
  L.loading = false;
  render();
}

function render() {
  if (!L.active) return;
  const a = L.account;
  let body = '';
  let foot = '';
  if (L.step === 1 && L.from === 'account') {
    const rows = L.candidates.map(s => {
      const other = s.owner && s.owner.uid !== a.uid;
      const mine = s.owner && s.owner.uid === a.uid;
      return `<label class="pick ${s.owner ? 'off' : ''}">${s.owner ? '<span style="width:16px"></span>' : `<input type="checkbox" data-pick="${esc(s.id)}" ${L.picked.has(s.id) ? 'checked' : ''}>`}
        ${ph(s.cover)}<div><b>${esc(s.title)}</b><small>${s.submitter ? esc(s.submitter) : '未署名'} · 投稿于 ${day(s.createdAt)} · ${STATUS[s.status] || ''}</small></div>
        ${other ? `<span class="chip">已在 UID ${esc(s.owner.uid ?? '?')} 下</span>` : mine ? '<span class="chip green">已在这个账号下</span>' : ''}</label>`;
    }).join('');
    body = `<input class="input" id="linkQ" placeholder="标题、投稿人或投稿编号" value="${esc(L.q)}" autocomplete="off" style="margin-bottom:8px">
      ${L.error ? `<p style="color:var(--danger-text);margin:6px 0" role="alert">投稿没有读出来：${esc(L.error)}</p>` : ''}
      ${rows || (L.searching ? '<div class="empty" style="padding:20px" role="status">正在读取…</div>' : '<div class="empty" style="padding:20px">没有匹配的投稿。</div>')}`;
    foot = `<span class="muted" id="pickCount" style="margin-right:auto;font-size:13px">已选 ${L.picked.size} 篇</span><button class="btn" data-act="dlg-close">取消</button>
      <button class="btn primary" data-act="link-next" ${L.picked.size ? '' : 'disabled'}>下一步</button>`;
  } else if (L.step === 1 && L.from === 'sub') {
    body = `<form class="acc-search" data-form="link-acc"><input class="input" id="linkAccQ" placeholder="UID 或邮箱" value="${esc(L.accQ)}" autocomplete="off" aria-label="UID 或邮箱"><button class="btn" type="submit">查询</button></form>
      ${L.loading ? '<p class="muted" style="margin:10px 0 0" role="status">正在查询…</p>' : ''}
      ${L.accMiss ? `<p style="color:var(--danger-text);margin:10px 0 0" role="alert">${esc(L.accMiss)}</p>` : ''}
      ${a ? `<div class="owner-row" style="margin-top:12px"><div><b class="mono">UID ${esc(a.uid ?? '?')}</b> <span class="muted">${esc(a.emailMasked)}</span><small>注册于 ${day(a.createdAt)} · 名下 ${L.accOwned} 篇</small></div>
        <span class="chip ${a.deleting ? 'amber' : 'green'} dot">${a.deleting ? '注销中' : '正常'}</span></div>` : ''}`;
    foot = `<button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="link-next" ${a && !a.deleting ? '' : 'disabled'}>下一步</button>`;
  } else {
    const items = [...L.picked.values()];
    body = `<div class="confirm-sum">把 <b>${items.length} 篇</b>投稿关联到 <b class="mono">UID ${esc(a.uid)}</b>（${esc(a.emailMasked)}）</div>
      ${items.map(s => `<div class="pick">${ph(s.cover)}<div><b>${esc(s.title)}</b><small>署名 ${s.submitter ? esc(s.submitter) : '未署名'}${s.authorUrl ? ' · ' + esc(s.authorUrl) : ''} · 投稿于 ${day(s.createdAt)}</small></div></div>`).join('')}
      <p class="muted" style="font-size:13px;margin:10px 0 0">关联后作者能在「我的投稿」里修改说明和撤回；注销账号时按作者的选择撤回或转匿名。</p>`;
    foot = `<button class="btn" data-act="link-back">上一步</button><button class="btn primary" data-act="link-confirm">确认关联</button>`;
  }
  const title = L.from === 'account' ? `关联投稿到 UID ${a?.uid}` : `关联「${sub(L.subId)?.title || ''}」到账号`;
  const focused = document.activeElement?.id;
  dlg().innerHTML = `<div class="dlg-head"><h2>${esc(title)}</h2><button class="btn sm ghost" data-act="dlg-close" aria-label="关闭">关闭</button></div>
    <div class="dlg-body">${body}</div><div class="dlg-foot">${foot}</div>`;
  hydrateImages(dlg());
  const keep = focused && dlg().querySelector('#' + CSS.escape(focused));
  if (keep) {
    keep.focus();
    if (typeof keep.value === 'string' && keep.setSelectionRange) try { keep.setSelectionRange(keep.value.length, keep.value.length); } catch {}
  } else if (L.step === 1) {
    dlg().querySelector('#linkQ, #linkAccQ')?.focus();
  }
}

function confirmLink() {
  const items = [...L.picked.values()];
  const account = L.account;
  if (!items.length || !account) return;
  const uid = account.uid;
  const label = `关联 ${items.length} 篇投稿到 UID ${uid}`;
  const counts = D.overview?.accounts;
  const before = new Map(items.map(s => [s.id, sub(s.id)?.owner || null]));
  const owner = { uid, emailMasked: account.emailMasked, via: 'admin', linkedAt: Date.now(), deleting: false };
  save(label, {
    ids: items.map(s => s.id),
    apply: () => {
      items.forEach(s => { const item = sub(s.id); if (item) item.owner = { ...owner }; });
      if (counts?.enabled) counts.linked += items.length;
    },
    revert: () => {
      items.forEach(s => { const item = sub(s.id); if (item) item.owner = before.get(s.id); });
      if (counts?.enabled) counts.linked = Math.max(0, counts.linked - items.length);
    },
    request: () => v2Post('link', { uid, ids: items.map(s => s.id) }),
    done: data => {
      for (const s of items) {
        const item = sub(s.id);
        if (item) item.owner = data.owners?.[s.id] || null;
      }
      if (counts?.enabled) counts.linked += data.linked.length - items.length;
      const blocked = data.blocked.filter(entry => entry.reason !== 'already');
      if (blocked.length) toast(`${blocked.length} 篇没有关联：${blocked[0].message}`);
      refreshAccount(uid);
      bus.render();
    },
  });
  dlg().close();
  toast(`已${label}`);
  bus.render();
}

export function click(event) {
  if (!L.active || !event.target.closest('#dlg')) return false;
  const t = event.target.closest('[data-act]');
  switch (t?.dataset.act) {
    case 'link-next': L.step = 2; render(); return true;
    case 'link-back': L.step = 1; render(); return true;
    case 'link-confirm': confirmLink(); return true;
    default: return false;
  }
}

export function change(event) {
  if (!L.active) return false;
  const t = event.target;
  if (!t.dataset.pick) return false;
  const s = L.candidates.find(one => one.id === t.dataset.pick);
  if (t.checked && s) {
    if (L.picked.size >= LIMIT) { t.checked = false; toast(`一次最多关联 ${LIMIT} 篇`); return true; }
    L.picked.set(s.id, brief(s));
  } else {
    L.picked.delete(t.dataset.pick);
  }
  $('#pickCount').textContent = `已选 ${L.picked.size} 篇`;
  $('[data-act="link-next"]').disabled = !L.picked.size;
  return true;
}

export function input(event) {
  if (!L.active || event.target.id !== 'linkQ') return false;
  L.q = event.target.value;
  clearTimeout(timer);
  timer = setTimeout(loadCandidates, 200);
  return true;
}

export function submit(event) {
  if (!L.active || event.target.dataset.form !== 'link-acc') return false;
  findAccount();
  return true;
}
