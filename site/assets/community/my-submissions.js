import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { readOwnedRecords } from '../app/local-ownership.js';
import { claimOutcomeLabel, claimOwnerRecords, ownerAction, ownerRecords, pendingClaimRecords, saveOwnerRecord } from './owner-records.js';
import { listAccountSubmissions } from '../app/account-client.js';
import { loginForSubmissions, submissionAccountState } from '../app/account-slots.js';
import { escHtml } from './utils.js';
import { isEntryNsfw, isR18gEntry } from '../app/access.js';

export const COMMUNITY_SUBMISSIONS_KEY = 'fadian-community-submissions-v1';
let mask = null;
let getEntries = () => [];
let openEntry = null;
let openingEntry = false;
let revision = 0;
let editing = null;
let filter = '';
let accountId = null;
let cloudRows = null;
let cloudError = '';
let claimBusy = false;
let claimReport = [];
const statuses = new Map();
const inFlight = new Set();
const labels = {pending:'待审核', approved:'已公开', rejected:'未通过', deleted:'已移除', hidden:'已下架', withdrawn:'已撤回'};

function records() {
  const all = new Map(readOwnedRecords(COMMUNITY_SUBMISSIONS_KEY).map(row => [row.id, row]));
  for (const [id, row] of ownerRecords()) all.set(id, row);
  if (submissionAccountState().user?.id === accountId) {
    for (const row of cloudRows || []) {
      const local = all.get(row.id);
      all.set(row.id, {...local, ...row, accountOwned: true, localThumbnail:local?.thumbnail});
    }
  }
  return [...all.values()].sort((a,b) => b.createdAt - a.createdAt);
}

function formatDate(value) {
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  try { return new Date(ts).toLocaleDateString('zh-CN'); } catch { return ''; }
}

function ensureMask() {
  if (mask?.isConnected) return mask;
  mask = document.createElement('div'); mask.id = 'mySubmissionsPanel'; mask.className = 'community-mask community-action-mask';
  mask.hidden = true; mask.setAttribute('role','dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','mySubmissionsTitle');
  mask.innerHTML = '<div class="dialog-panel my-submissions-panel"><button class="ui-press dialog-close" type="button" data-my-submissions-close aria-label="关闭">×</button>' +
    '<h2 id="mySubmissionsTitle">我的投稿</h2><p class="my-submissions-note"></p><div data-claim-card></div><p data-claim-report role="status"></p>' +
    '<div class="compose-owner-filters" role="group" aria-label="按投稿状态筛选">' +
    ['', 'approved', 'pending', 'rejected', 'withdrawn'].map(key => '<button type="button" data-owner-filter="' + key + '"' + (key === 'withdrawn' ? ' hidden' : '') + '>' + (labels[key] || '全部') + '<span class="owner-filter-count" data-owner-filter-count hidden></span></button>').join('') + '</div>' +
    '<div class="my-submissions-list"></div><p data-owner-message role="status"></p></div>';
  document.body.appendChild(mask);
  mask.querySelector('[data-my-submissions-close]')?.addEventListener('click', () => closeMask(mask));
  bindBackdropDismiss(mask, () => closeMask(mask));
  configureMask(mask, {
    onOpen: () => { if (submissionAccountState().user || ownerRecords().size) void refreshStatus(); },
    onClose: () => { revision++; editing = null; },
  });
  document.addEventListener('account:changed', () => {
    const nextId = submissionAccountState().user?.id || null;
    if (nextId !== accountId) {
      revision++; editing = null; cloudRows = null; claimReport = []; cloudError = ''; accountId = nextId;
      showMessage('');
      if (mask.classList.contains('show')) void refreshStatus();
    }
    renderMySubmissions({preserveEditor:true});
  });
  mask.addEventListener('click', onClick);
  mask.addEventListener('keydown', event => {
    if (isGlobalShortcutBlocked(event, mask)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMask(mask); }
    else trapFocus(event, mask);
  });
  return mask;
}

function showMessage(text) {
  const el = mask?.querySelector('[data-owner-message]');
  if (el) el.textContent = text;
}

async function onClick(event) {
  const filterButton = event.target.closest('[data-owner-filter]');
  if (filterButton?.dataset.ownerFilter !== undefined) {
    filter = filterButton.dataset.ownerFilter; editing = null; renderMySubmissions(); return;
  }
  const claimButton = event.target.closest('[data-claim-action]');
  if (claimButton?.dataset.claimAction) {
    if (claimButton.dataset.claimAction === 'login') {
      try { await loginForSubmissions(); } catch (error) { showMessage(error.message); }
    } else if (claimButton.dataset.claimAction === 'retry') {
      await refreshStatus();
    } else if (claimButton.dataset.claimAction === 'claim') {
      await claimLocal();
    }
    return;
  }
  const editButton = event.target.closest('[data-owner-action]');
  if (editButton?.dataset.ownerAction) {
    const record = records().find(row => row.id === editButton.dataset.id);
    if (!record || inFlight.has(record.id)) return;
    const action = editButton.dataset.ownerAction;
    if (action === 'cancel') { editing = null; renderMySubmissions(); return; }
    if (action === 'confirm-edit' || action === 'confirm-withdraw') {
      const editingComment = action === 'confirm-edit' ? mask.querySelector('[data-owner-comment]')?.value : undefined;
      const userId = accountId;
      inFlight.add(record.id); revision++; editButton.disabled = true;
      try {
        const updated = await ownerAction(record, action === 'confirm-edit' ? 'edit' : 'withdraw', editingComment);
        const local = ownerRecords().get(record.id);
        if (updated.status === 'withdrawn' && local?.thumbnail) saveOwnerRecord({...local, thumbnail:''});
        if (local) statuses.set(record.id, updated);
        if (accountId !== userId) return;
        if (cloudRows) cloudRows = cloudRows.map(row => row.id === record.id ? {...row, ...updated} : row);
        editing = null;
        document.dispatchEvent(new CustomEvent('community:owner-changed',{detail:{id:record.id,status:updated.status}}));
        const message = action === 'confirm-edit' ? '说明已更新' : '投稿已撤回';
        showMessage(message);
        toast(message);
      } catch (error) { if (accountId === userId) showMessage(error.message); }
      finally { inFlight.delete(record.id); renderMySubmissions(); }
      return;
    }
    if (action === 'refresh') { await refreshStatus(); return; }
    editing = {id:record.id, action}; renderMySubmissions();
    mask.querySelector('[data-owner-comment], [data-owner-action="confirm-withdraw"]')?.focus();
    return;
  }
  const button = event.target.closest('[data-my-submission-id]');
  if (!button || button.disabled || openingEntry) return;
  const entry = getEntries().find(item => String(item.id) === button.dataset.mySubmissionId);
  if (!entry) return;
  openingEntry = true; button.setAttribute('aria-busy','true');
  try {
    if (await openEntry?.(entry, {consumeLayer:true}) !== false) closeMask(mask, {historyMode:'none'});
  } finally { openingEntry = false; button.removeAttribute('aria-busy'); }
}

async function claimLocal() {
  const userId = submissionAccountState().user?.id;
  if (claimBusy || !cloudRows || !userId || userId !== accountId) return;
  claimBusy = true; claimReport = [];
  const pending = pendingClaimRecords(cloudRows);
  const titles = new Map(pending.map(row => [row.id,row.title]));
  renderMySubmissions();
  try {
    await claimOwnerRecords(pending, userId, batch => {
      if (accountId === userId) claimReport.push(...batch.map(row => ({...row, title:titles.get(row.id)})));
    });
  } catch (error) { if (accountId === userId) showMessage(error.message); }
  finally {
    claimBusy = false;
    if (accountId === userId && mask.classList.contains('show')) await refreshStatus();
    else if (mask.classList.contains('show')) renderMySubmissions({preserveEditor:true});
  }
}

function paintAccountControls() {
  const {available, user} = submissionAccountState();
  const note = mask.querySelector('.my-submissions-note');
  note.textContent = user ? '当前账号 ' + user.emailMasked + '。'
    : '凭据保存在当前浏览器，清理浏览器数据后将无法管理仅存在本机的投稿。';
  const card = mask.querySelector('[data-claim-card]');
  const button = (action, label, { primary = false, disabled = false } = {}) => '<button type="button" class="panel-action is-sm' + (primary ? ' is-primary' : '') + '" data-claim-action="' + action + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  let content = '';
  if (available) {
    if (!user) content = '<span>登录以跨设备管理投稿</span>' + button('login', '登录', { primary: true });
    else if (cloudError) content = '<span>' + escHtml(cloudError) + '</span>' + button('retry', '重新查询');
    else if (!cloudRows) content = '<span>正在读取账号投稿…</span>';
    else {
      const pending = pendingClaimRecords(cloudRows).length;
      if (pending) content = '<span><b>本机有 ' + pending + ' 篇投稿待认领</b><small>确认这些投稿属于你后，加入当前账号。</small></span>'
        + button('claim', claimBusy ? '正在加入…' : '加入账号', { primary: true, disabled: claimBusy });
    }
  }
  card.innerHTML = content;
  card.hidden = !card.innerHTML;
  const report = mask.querySelector('[data-claim-report]');
  report.textContent = claimReport.map(row => '《' + (row.title || row.id) + '》' + claimOutcomeLabel(row.status)).join('；');
  report.hidden = !claimReport.length;
  mask.querySelectorAll('[data-owner-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.ownerFilter === filter)));
}

function ownerButtons(row, status) {
  if (!(row.ownerToken || row.accountOwned) || status === 'withdrawn') return '';
  const btn = (action, label, cls = '') => '<button type="button"' + (cls ? ' class="' + cls + '"' : '') + ' data-owner-action="' + action + '" data-id="' + escHtml(row.id) + '">' + label + '</button>';
  if (editing?.id === row.id) {
    if (editing.action === 'withdraw') return '<small>撤回后将从广场移除。</small>' + btn('confirm-withdraw', '确认撤回', 'panel-action is-danger is-sm') + btn('cancel', '取消', 'panel-action is-sm');
    return '<label>作品说明<textarea data-owner-comment maxlength="500">' + escHtml((row.accountOwned ? row.comment : statuses.get(row.id)?.comment) || '') +
      '</textarea></label><small>公开作品修改说明后需重新审核。</small>' + btn('confirm-edit', '保存说明', 'panel-action is-primary is-sm') + btn('cancel', '取消', 'panel-action is-sm');
  }
  if (!labels[status]) return btn('refresh', '重新查询');
  return (['pending', 'approved'].includes(status) ? btn('edit', '修改说明') : '') + btn('withdraw', '撤回', 'is-withdraw');
}

export function renderMySubmissions({ preserveEditor = false } = {}) {
  const list = ensureMask().querySelector('.my-submissions-list');
  const draft = preserveEditor && editing?.action === 'edit' ? list.querySelector('[data-owner-comment]') : null;
  const refocusDraft = draft && document.activeElement === draft;
  const rows = records(), entries = new Map(getEntries().map(entry => [String(entry.id ?? ''),entry]));
  document.querySelectorAll('[data-my-submissions-count]').forEach(node => {
    node.textContent = rows.length ? String(rows.length) : ''; node.hidden = !rows.length;
  });
  const managed = rows.filter(row => row.ownerToken || row.accountOwned);
  const legacy = rows.filter(row => !row.ownerToken && !row.accountOwned);
  const counts = { '': rows.length, approved: 0, pending: 0, rejected: 0, withdrawn: 0 };
  for (const row of managed) {
    const mine = row.accountOwned ? row : statuses.get(row.id);
    if (mine?.status && Object.hasOwn(counts, mine.status)) counts[mine.status]++;
  }
  for (const row of legacy) {
    if (entries.has(row.id)) counts.approved++;
  }
  if (filter === 'withdrawn' && counts.withdrawn === 0) filter = '';
  paintAccountControls();
  mask.querySelectorAll('[data-owner-filter]').forEach(button => {
    const key = button.dataset.ownerFilter;
    const n = counts[key] || 0;
    if (key === 'withdrawn') button.hidden = n === 0;
    const badge = button.querySelector('[data-owner-filter-count]');
    if (badge) { badge.textContent = n ? String(n) : ''; badge.hidden = !n; }
  });
  const cards = managed.map(row => {
    const mine = row.accountOwned ? row : statuses.get(row.id);
    const status = mine?.status;
    if (filter && status !== filter) return '';
    const text = labels[status] || mine?.error || '查询中…';
    const readable = status === 'approved' && entries.has(row.id);
    const publicEntry = entries.get(row.id);
    const safePublic = readable && !isEntryNsfw(publicEntry) && !publicEntry.nsfw && !isR18gEntry(publicEntry)
      && !(publicEntry.path || []).some(part => /nsfw|r18/i.test(part));
    const localThumb = row.accountOwned ? row.localThumbnail : row.thumbnail;
    const safeThumb = row.ownerToken && localThumb?.length <= 24000 && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(localThumb);
    const privateThumb = row.accountOwned && !row.nsfw && (status === 'pending' || safePublic)
      && /^(?:https:\/\/|\/(?!\/))/.test(row.thumbnail || '') ? row.thumbnail : '';
    const thumb = privateThumb || ((status === 'pending' || safePublic) && !row.nsfw && safeThumb ? localThumb :
      (safePublic && /^https?:\/\//i.test(publicEntry.image || '') ? publicEntry.image : ''));
    return '<div class="compose-owner-record' + (readable ? ' is-readable' : '') + '"><button type="button" class="ui-press my-submission-item" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      (thumb ? '<img class="compose-owner-thumb" loading="lazy" src="' + escHtml(thumb) + '" alt="">' : '<i class="compose-owner-thumb placeholder" aria-hidden="true">◇</i>') +
      '<span><b>' + escHtml(mine?.title || row.title || '未命名投稿') + '</b><small>' +
      escHtml([formatDate(row.createdAt), row.accountOwned ? '账号同步' : '仅本机凭据'].filter(Boolean).join(' · ')) + '</small></span><em class="state-' +
      escHtml(status || 'unknown') + (readable ? ' is-published' : '') + '">' + escHtml(text) + '</em>' +
      (readable ? '<i class="my-submission-open-hint" aria-hidden="true">查看 ↗</i>' : '') + '</button><div class="compose-owner-actions">' +
      (status === 'rejected' && mine?.reason ? '<small>退回原因 · ' + escHtml(mine.reason) + '</small>' : '') + ownerButtons(row,status) + '</div></div>';
  }).join('');
  const oldLinks = legacy.filter(row => !filter || (filter === 'approved' && entries.has(row.id))).map(row => {
    const readable = entries.has(row.id);
    return '<button type="button" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      escHtml(row.title || '未命名投稿') + ' · ' + (readable ? '已公开' : '尚未公开') + '</button>';
  }).join('');
  const footnote = oldLinks ? '<aside class="my-submissions-footnote"><p>更早的投稿没有管理凭据，可在公开列表核对。</p>' + oldLinks + '</aside>' : '';
  const waitingForAccount = submissionAccountState().user && !cloudRows && !cloudError;
  const empty = waitingForAccount ? '' : '<div class="my-submissions-empty"><p>' + (filter ? '没有符合此状态的投稿。' : '暂无投稿记录。') + '</p>' +
    (filter ? '' : '<button type="button" class="panel-action is-primary is-sm" data-open-submit>投稿作品</button>') + '</div>';
  list.innerHTML = (cards + footnote) || empty;
  if (draft) {
    const replacement = list.querySelector('[data-owner-comment]');
    if (replacement) {
      replacement.replaceWith(draft);
      if (refocusDraft) draft.focus({ preventScroll: true });
    }
  }
}

async function refreshStatus() {
  const version = ++revision, userId = submissionAccountState().user?.id || null;
  if (userId !== accountId) { cloudRows = null; claimReport = []; }
  accountId = userId; cloudError = '';
  if (userId) {
    try {
      const loaded = await listAccountSubmissions({expectedUserId:userId});
      if (version !== revision || submissionAccountState().user?.id !== userId) return;
      cloudRows = loaded;
    } catch (error) {
      if (version !== revision) return;
      cloudRows = null; cloudError = error.message;
    }
  }
  const cloudIds = new Set((cloudRows || []).map(row => row.id));
  const queue = [...ownerRecords().values()].filter(row => !cloudIds.has(row.id));
  renderMySubmissions({preserveEditor:true});
  async function next() {
    while (queue.length && version === revision) {
      const row = queue.shift();
      try {
        const status = await ownerAction(row, 'status');
        if (status.status === 'withdrawn' && row.thumbnail) saveOwnerRecord({...row, thumbnail:''});
        if (version === revision && !inFlight.has(row.id)) statuses.set(row.id, status);
      } catch {
        if (version === revision) statuses.set(row.id, {error:'状态暂不可用'});
      }
    }
  }
  await Promise.all([next(),next(),next()]);
  if (version === revision) renderMySubmissions({preserveEditor:true});
}

export function openMySubmissions(trigger = document.activeElement, options = {}) {
  editing = null; filter = ''; claimReport = []; cloudRows = null; cloudError = '';
  accountId = submissionAccountState().user?.id || null;
  renderMySubmissions(); showMessage('');
  openMask(ensureMask(), trigger, options);
}

export function initMySubmissions(options = {}) {
  getEntries = typeof options.getEntries === 'function' ? options.getEntries : getEntries;
  openEntry = typeof options.openEntry === 'function' ? options.openEntry : openEntry;
  renderMySubmissions();
}
