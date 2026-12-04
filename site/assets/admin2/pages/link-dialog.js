// 关联对话框：从账号进（挑投稿）或从投稿进（按名称、UID 或邮箱挑账号），两步：选择 → 确认。

import { D, STATUS, sub, cover } from '../state.js';
import { $, esc, day, toast, byline, accountLabel } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { ph, hydrateImages } from '../media.js';
import { bus } from '../bus.js';
import { refreshAccount } from './accounts.js';

const LIMIT = 50; // 接口一次最多关联 50 篇
const L = { active: false, from: '', account: null, subId: null, picked: new Map(), q: '', step: 1, accQ: '', accounts: [], accTotal: 0,
  candidates: [], error: '', searching: false };
let timer = 0;
let controller = null;

const dlg = () => $('#dlg');

const brief = s => ({ id: s.id, title: s.title, submitter: s.submitter, authorUrl: s.authorUrl, createdAt: s.createdAt, status: s.status,
  cover: s.cover || cover(s), owner: s.owner || null });

export function open(from, key) {
  Object.assign(L, { active: true, from, account: null, subId: from === 'sub' ? key : null, picked: new Map(), q: '', step: 1,
    accQ: '', accounts: [], accTotal: 0, candidates: [], error: '', searching: false });
  if (from === 'account') {
    L.account = D.account?.account?.uid === key ? D.account.account : null;
    if (!L.account) return;
    loadCandidates();
  } else {
    const s = sub(key);
    if (!s) return;
    L.picked.set(s.id, brief(s));
    findAccounts();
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

// 空着时列出最新注册的账号；选中的账号不在新结果里就取消选中，免得「下一步」关联到看不见的账号。
async function findAccounts() {
  clearTimeout(timer);
  controller?.abort();
  controller = new AbortController();
  L.searching = true;
  L.error = '';
  render();
  try {
    const data = await v2('accounts', { q: L.accQ.trim() }, { signal: controller.signal });
    L.accounts = data.items;
    L.accTotal = data.total;
    if (data.enabled === false) L.error = '账号功能没有开启';
    if (L.account && !L.accounts.some(a => a.uid === L.account.uid)) L.account = null;
  } catch (error) {
    if (error.name === 'AbortError') return;
    L.error = error.message;
  }
  L.searching = false;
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
        ${ph(s.cover)}<div><b>${esc(s.title)}</b><small>${esc(byline(s))} · 投稿于 ${day(s.createdAt)} · ${STATUS[s.status] || ''}</small></div>
        ${other ? `<span class="chip">已在 UID ${esc(s.owner.uid ?? '?')} 下</span>` : mine ? '<span class="chip green">已在这个账号下</span>' : ''}</label>`;
    }).join('');
    body = `<input class="input" id="linkQ" placeholder="标题、投稿人或投稿编号" value="${esc(L.q)}" autocomplete="off" style="margin-bottom:8px">
      ${L.error ? `<p style="color:var(--danger-text);margin:6px 0" role="alert">投稿没有读出来：${esc(L.error)}</p>` : ''}
      ${rows || (L.searching ? '<div class="empty" style="padding:20px" role="status">正在读取…</div>' : '<div class="empty" style="padding:20px">没有匹配的投稿。</div>')}`;
    foot = `<span class="muted" id="pickCount" style="margin-right:auto;font-size:13px">已选 ${L.picked.size} 篇</span><button class="btn" data-act="dlg-close">取消</button>
      <button class="btn primary" data-act="link-next" ${L.picked.size ? '' : 'disabled'}>下一步</button>`;
  } else if (L.step === 1 && L.from === 'sub') {
    const rows = L.accounts.map(one => `<label class="pick ${one.deleting ? 'off' : ''}">
      <input type="radio" name="linkAcc" data-pick-acc="${esc(one.uid ?? '')}" ${a?.uid === one.uid ? 'checked' : ''} ${one.deleting ? 'disabled' : ''}>
      <div><b class="${one.named ? '' : 'muted'}">${esc(one.name || '—')}</b><small>UID ${esc(one.uid ?? '?')} · ${esc(one.emailMasked)} · 注册于 ${day(one.createdAt)} · 名下 ${one.owned} 篇</small></div>
      ${one.deleting ? '<span class="chip amber">注销中，不能关联</span>' : ''}</label>`).join('');
    const shown = L.accounts.length < L.accTotal ? `<p class="muted" style="font-size:12px;margin:8px 0 0">共 ${L.accTotal} 个，显示前 ${L.accounts.length} 个</p>` : '';
    body = `<form data-form="link-acc"><input class="input" id="linkAccQ" placeholder="名称、UID 或邮箱" value="${esc(L.accQ)}" autocomplete="off" aria-label="名称、UID 或邮箱" style="margin-bottom:8px"></form>
      ${L.error ? `<p style="color:var(--danger-text);margin:6px 0" role="alert">账号没有读出来：${esc(L.error)}</p>` : ''}
      ${rows || (L.searching ? '<div class="empty" style="padding:20px" role="status">正在读取…</div>' : L.error ? '' : '<div class="empty" style="padding:20px">没有匹配的账号。</div>')}${shown}`;
    foot = `<button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="link-next" ${a && !a.deleting ? '' : 'disabled'}>下一步</button>`;
  } else {
    const items = [...L.picked.values()];
    const who = a.named ? `<b>${esc(a.name)}</b>（UID ${esc(a.uid)} · ${esc(a.emailMasked)}）` : `<b class="mono">UID ${esc(a.uid)}</b>（${esc(a.emailMasked)}）`;
    body = `<div class="confirm-sum">把 <b>${items.length} 篇</b>投稿关联到 ${who}</div>
      ${items.map(s => `<div class="pick">${ph(s.cover)}<div><b>${esc(s.title)}</b><small>署名 ${esc(byline(s))}${s.authorUrl ? ' · ' + esc(s.authorUrl) : ''} · 投稿于 ${day(s.createdAt)}</small></div></div>`).join('')}
      <p class="muted" style="font-size:13px;margin:10px 0 0">关联后公开署名改用这个账号的昵称、UID、头像和主页；作者能在「我的投稿」里修改说明和撤回；注销账号时按作者的选择撤回或转匿名。</p>`;
    foot = `<button class="btn" data-act="link-back">上一步</button><button class="btn primary" data-act="link-confirm">确认关联</button>`;
  }
  const title = L.from === 'account' ? `关联投稿到 ${accountLabel(a)}` : `关联「${sub(L.subId)?.title || ''}」到账号`;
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
  const label = `关联 ${items.length} 篇投稿到 ${accountLabel(account)}`;
  const counts = D.overview?.accounts;
  const before = new Map(items.map(s => [s.id, sub(s.id)?.owner || null]));
  const owner = { uid, name: account.name, named: account.named, emailMasked: account.emailMasked, via: 'admin', linkedAt: Date.now(), deleting: false };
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
  if (t.dataset.pickAcc !== undefined) {
    L.account = L.accounts.find(one => String(one.uid) === t.dataset.pickAcc && !one.deleting) || null;
    $('[data-act="link-next"]').disabled = !L.account;
    return true;
  }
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
  if (!L.active) return false;
  const id = event.target.id;
  if (id !== 'linkQ' && id !== 'linkAccQ') return false;
  clearTimeout(timer);
  if (id === 'linkQ') {
    L.q = event.target.value;
    timer = setTimeout(loadCandidates, 200);
  } else {
    L.accQ = event.target.value;
    timer = setTimeout(findAccounts, 200);
  }
  return true;
}

export function submit(event) {
  if (!L.active || event.target.dataset.form !== 'link-acc') return false;
  L.accQ = $('#linkAccQ').value;
  findAccounts();
  return true;
}
