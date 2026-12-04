import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readOwnedRecords } from '../app/local-ownership.js';
import { claimOutcomeLabel, claimOwnerRecords, ownerAction, ownerRecords, pendingClaimRecords, saveOwnerRecord } from './owner-records.js';
import { listAccountSubmissions } from '../app/account-client.js';
import { effectiveDisplayName } from '../app/account-profile.js';
import { loginForSubmissions, submissionAccountState } from '../app/account-slots.js';
import { escHtml } from './utils.js';
import { isEntryNsfw, isR18gEntry } from '../app/access.js';
import { animateUi } from '../app/ui-motion.js';
import { COMMUNITY_REFRESH_MS } from '../app/community-codex.js';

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
let refreshTimer;
let refreshing = 0;
const statuses = new Map();
const inFlight = new Set();
// 刚请求人工复审成功的稿 → 开始打勾的时刻。动画播放期间面板重绘（广场刷新会紧接着重绘一次）就从已播的进度接着播，
// 过了这段时间只显示静态结果。
const freshAppeals = new Map();
const APPEAL_FX_MS = 1000;
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.6 6.5 11.7 12.8 4.6"/></svg>';
const labels = {pending:'待审核', approved:'已公开', rejected:'未通过', deleted:'已移除', hidden:'已下架', withdrawn:'已撤回'};
// 审核进度：服务器给的阶段代号 → 状态胶囊上的字，以及胶囊下面那行说明。旧回执没有代号时只显示 labels 里的状态。
const STAGE_LABELS = {
  pending: {machine:'等待机审', held:'转人工审核', manual:'等待人工审核', appeal:'人工复审中'},
  rejected: {ai:'AI 机审退回', manual:'人工审核退回', appeal:'复审未通过'},
};
const STAGE_NOTES = {
  'pending:machine': 'AI 机审后自动公开、退回，或转人工审核。',
  'pending:held': 'AI 机审没有直接通过，已转给维护者人工审核。',
  'pending:manual': '维护者人工审核后公开或退回。',
  'approved:ai': 'AI 机审通过',
  'approved:manual': '人工审核通过',
  'approved:appeal': '人工复审通过',
  'hidden:': '维护者已下架，广场不再显示。',
};

function stateLabel(status, mine) {
  const stage = mine?.stage || (status === 'rejected' && mine?.aiRejected ? 'ai' : '');
  return STAGE_LABELS[status]?.[stage] || labels[status];
}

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
  // new Date(undefined) 不抛错，会显示 Invalid Date
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  try { return new Date(time).toLocaleDateString('zh-CN'); } catch { return ''; }
}

function ensureMask() {
  if (mask?.isConnected) return mask;
  mask = document.createElement('div'); mask.id = 'mySubmissionsPanel'; mask.className = 'community-mask community-action-mask';
  mask.hidden = true; mask.setAttribute('role','dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','mySubmissionsTitle');
  mask.innerHTML = '<div class="dialog-panel my-submissions-panel"><button class="ui-press dialog-close" type="button" data-my-submissions-close aria-label="关闭">×</button>' +
    '<h2 id="mySubmissionsTitle">我的投稿</h2><p class="my-submissions-note"></p><div data-claim-card></div><p data-claim-report role="status"></p>' +
    '<div class="compose-owner-filters" role="group" aria-label="按投稿状态筛选">' +
    ['', 'approved', 'pending', 'rejected'].map(key => '<button type="button" class="ui-press" data-owner-filter="' + key + '">' + (labels[key] || '全部') + '</button>').join('') + '</div>' +
    '<div class="my-submissions-list"></div><p data-owner-message role="status"></p></div>';
  document.body.appendChild(mask);
  mask.querySelector('[data-my-submissions-close]')?.addEventListener('click', () => closeMask(mask));
  bindBackdropDismiss(mask, () => closeMask(mask));
  configureMask(mask, {
    onOpen: () => {
      if (submissionAccountState().user || ownerRecords().size) void refreshStatus();
      refreshTimer = setInterval(refreshOpenMySubmissions, COMMUNITY_REFRESH_MS);
    },
    onClose: () => {
      clearInterval(refreshTimer);
      revision++; editing = null;
    },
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
    if (filter !== filterButton.dataset.ownerFilter) {
      filter = filterButton.dataset.ownerFilter; editing = null; renderMySubmissions();
      animateUi(mask.querySelector('.my-submissions-list'), [{ opacity: .65 }, { opacity: 1 }]);
    }
    return;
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
    if (action === 'confirm-edit' || action === 'confirm-withdraw' || action === 'appeal') {
      const editingComment = action === 'confirm-edit' ? mask.querySelector('[data-owner-comment]')?.value : undefined;
      const userId = accountId;
      const editor = editing;
      inFlight.add(record.id); revision++;
      renderMySubmissions({preserveEditor:true});
      try {
        const updated = await ownerAction(record, action === 'appeal' ? 'appeal' : action === 'confirm-edit' ? 'edit' : 'withdraw', editingComment);
        const local = ownerRecords().get(record.id);
        if (updated.status === 'withdrawn' && local?.thumbnail) saveOwnerRecord({...local, thumbnail:''});
        if (local) statuses.set(record.id, updated);
        if (accountId !== userId) return;
        if (cloudRows) cloudRows = cloudRows.map(row => row.id === record.id ? {...row, ...updated} : row);
        if (editing === editor) editing = null;
        if (action === 'appeal' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) freshAppeals.set(record.id, performance.now());
        document.dispatchEvent(new CustomEvent('community:owner-changed',{detail:{id:record.id,status:updated.status}}));
        showMessage(action === 'appeal' ? '已请求人工复审' : action === 'confirm-edit' ? '说明已更新' : '投稿已撤回');
      } catch (error) { if (accountId === userId) showMessage(error.message); }
      finally { inFlight.delete(record.id); renderMySubmissions({preserveEditor:true}); }
      return;
    }
    if (action === 'refresh') { await refreshStatus(); return; }
    editing = {id:record.id, action}; renderMySubmissions();
    const field = mask.querySelector('[data-owner-comment], [data-owner-action="confirm-withdraw"]');
    field?.focus();
    animateUi(field?.closest('.compose-owner-actions'), [{ opacity: .55, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }]);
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
  let linkedAny = false;
  renderMySubmissions();
  try {
    await claimOwnerRecords(pending, userId, batch => {
      if (batch.some(row => row.status === 'linked')) linkedAny = true;
      if (accountId === userId) claimReport.push(...batch.map(row => ({...row, title:titles.get(row.id)})));
    });
  } catch (error) { if (accountId === userId) showMessage(error.message); }
  finally {
    if (linkedAny) document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { claimed: true } }));
    claimBusy = false;
    if (accountId === userId && mask.classList.contains('show')) await refreshStatus();
    else if (mask.classList.contains('show')) renderMySubmissions({preserveEditor:true});
  }
}

function paintAccountControls() {
  const {available, user} = submissionAccountState();
  const note = mask.querySelector('.my-submissions-note');
  const displayName = user ? effectiveDisplayName(user.displayName, user.uid) : '';
  note.textContent = user
    ? '当前账号 ' + (displayName ? displayName + '（' + user.emailMasked + '）' : user.emailMasked) + '。'
    : '凭据保存在当前浏览器，清理浏览器数据后将无法管理投稿。';
  const card = mask.querySelector('[data-claim-card]');
  const button = (action, label, disabled = false) => '<button type="button" class="panel-action" data-claim-action="' + action + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  let content = '';
  if (available) {
    if (!user) content = '<span>登录以跨设备管理投稿</span>' + button('login','登录');
    else if (cloudError) content = '<span>' + escHtml(cloudError) + '</span>' + button('retry','重新查询');
    else if (!cloudRows) content = '<span>正在读取账号投稿…</span>';
    else {
      const pending = pendingClaimRecords(cloudRows).length;
      if (pending) content = '<span><b>本机有 ' + pending + ' 篇投稿待认领</b><small>加入账号后可跨设备管理，公开页面改用账号署名。</small></span>'
        + button('claim',claimBusy ? '正在加入…' : '加入账号',claimBusy);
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
  const busy = inFlight.has(row.id);
  const btn = (action, label) => {
    const waiting = busy && (action.startsWith('confirm-') || action === 'appeal');
    return '<button type="button" class="ui-press" data-owner-action="' + action + '" data-id="' + escHtml(row.id) + '"' +
      (waiting ? ' aria-busy="true" aria-disabled="true"' : busy ? ' disabled' : '') + '>' +
      (waiting ? '<span class="ui-loader" aria-hidden="true"></span>' : '') + label + '</button>';
  };
  if (editing?.id === row.id) {
    if (editing.action === 'withdraw') return '<small>撤回后将从广场移除。</small>' + btn('confirm-withdraw','确认撤回') + btn('cancel','取消');
    return '<label>作品说明<textarea data-owner-comment maxlength="500">' + escHtml((row.accountOwned ? row.comment : statuses.get(row.id)?.comment) || '') +
      '</textarea></label><small>公开作品修改说明后需重新审核。</small>' + btn('confirm-edit','保存说明') + btn('cancel','取消');
  }
  if (!labels[status]) return btn('refresh','重新查询');
  const mine = row.accountOwned ? row : statuses.get(row.id);
  const appeal = status === 'rejected' && mine?.aiRejected ? btn('appeal','请求人工复审') : '';
  return appeal + (['pending','approved'].includes(status) ? btn('edit','修改说明') : '') + btn('withdraw','撤回');
}

// 审核进度说明和退回理由。AI 自动退回的单独成块，下面就是「请求人工复审」。
function reviewNote(row, mine, status) {
  const reason = mine?.reason ? '理由：' + escHtml(mine.reason) : '';
  if (status === 'rejected' && mine?.aiRejected) {
    return '<div class="owner-ai-review"><b>AI 机审未通过退回，未经人工审核</b>' + (reason ? '<p>' + reason + '</p>' : '') +
      '<small>如果认为 AI 误判，请点击下方请求人工复审</small></div>';
  }
  if (status === 'rejected') return reason ? '<small>' + reason + '</small>' : '';
  if (status === 'pending' && mine?.appealedAt && (mine.stage || 'appeal') === 'appeal') {
    const elapsed = freshAppeals.has(row.id) ? performance.now() - freshAppeals.get(row.id) : Infinity;
    if (elapsed > APPEAL_FX_MS) freshAppeals.delete(row.id);
    const fresh = elapsed <= APPEAL_FX_MS ? ' is-fresh" style="--appeal-elapsed:' + Math.round(elapsed) + 'ms' : '';
    return '<div class="owner-appeal-state"><span class="owner-appeal-done' + fresh + '">' + CHECK_SVG + '已请求人工复审</span>' +
      (formatDate(mine.appealedAt) ? '<small>' + escHtml(formatDate(mine.appealedAt)) + '</small>' : '') + '</div>';
  }
  const note = STAGE_NOTES[status + ':' + (mine?.stage || '')];
  return note ? '<small>' + escHtml(note) + '</small>' : '';
}

export function renderMySubmissions({ preserveEditor = false } = {}) {
  const list = ensureMask().querySelector('.my-submissions-list');
  const focused = document.activeElement;
  const ownerButton = focused?.closest('[data-owner-action], [data-my-submission-id]');
  const claimAction = focused?.dataset.claimAction;
  paintAccountControls();
  const draft = preserveEditor && editing?.action === 'edit' ? list.querySelector('[data-owner-comment]') : null;
  const refocusDraft = draft && document.activeElement === draft;
  const rows = records(), entries = new Map(getEntries().map(entry => [String(entry.id ?? ''),entry]));
  document.querySelectorAll('[data-my-submissions-count]').forEach(node => {
    node.textContent = rows.length ? String(rows.length) : ''; node.hidden = !rows.length;
  });
  const managed = rows.filter(row => row.ownerToken || row.accountOwned);
  const legacy = rows.filter(row => !row.ownerToken && !row.accountOwned);
  const cards = managed.map(row => {
    const mine = row.accountOwned ? row : statuses.get(row.id);
    const status = mine?.status;
    if (filter && status !== filter) return '';
    const text = stateLabel(status, mine) || mine?.error || '查询中…';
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
    return '<div class="compose-owner-record"><button type="button" class="ui-press my-submission-item" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      (thumb ? '<img class="compose-owner-thumb" loading="lazy" src="' + escHtml(thumb) + '" alt="">' : '<i class="compose-owner-thumb placeholder" aria-hidden="true">◇</i>') +
      '<span><b>' + escHtml(mine?.title || row.title || '未命名投稿') + '</b><small>' + escHtml([formatDate(row.createdAt), row.accountOwned ? '已同步' : '仅本机凭据'].filter(Boolean).join(' · ')) + '</small></span><em class="state-' +
      escHtml(status || 'unknown') + (readable ? ' is-published' : '') + '">' + escHtml(text) + '</em></button><div class="compose-owner-actions">' +
      reviewNote(row, mine, status) + ownerButtons(row,status) + '</div></div>';
  }).join('');
  const oldLinks = legacy.filter(row => !filter || (filter === 'approved' && entries.has(row.id))).map(row => {
    const readable = entries.has(row.id);
    return '<button type="button" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      escHtml(row.title || '未命名投稿') + ' · ' + (readable ? '已公开' : '尚未公开') + '</button>';
  }).join('');
  const footnote = oldLinks ? '<aside class="my-submissions-footnote"><p>更早的投稿没有管理凭据，请核对。</p>' + oldLinks + '</aside>' : '';
  const waitingForAccount = submissionAccountState().user && !cloudRows && !cloudError;
  const empty = waitingForAccount ? '' : '<div class="my-submissions-empty">' + (filter ? '没有符合此状态的投稿。' : '暂无投稿记录。') + '</div>';
  list.innerHTML = (cards + footnote) || empty;
  if (draft) {
    const replacement = list.querySelector('[data-owner-comment]');
    if (replacement) {
      draft.readOnly = inFlight.has(editing.id);
      replacement.replaceWith(draft);
      if (refocusDraft) draft.focus({ preventScroll: true });
    }
  }
  if (ownerButton && !ownerButton.isConnected) {
    const id = CSS.escape(ownerButton.dataset.id || ownerButton.dataset.mySubmissionId);
    const action = ownerButton.dataset.ownerAction;
    const rowButton = name => list.querySelector('[data-id="' + id + '"][data-owner-action="' + name + '"]:not(:disabled)');
    const rowAction = action && (rowButton(action) || (action.startsWith('confirm-') && rowButton(action.slice(8))));
    const next = rowAction || list.querySelector('[data-id="' + id + '"]:not(:disabled), [data-my-submission-id="' + id + '"]:not(:disabled)');
    (next || mask.querySelector('[data-owner-filter][aria-pressed=true]')).focus({preventScroll:true});
  } else if (claimAction && !focused.isConnected) {
    (mask.querySelector('[data-claim-action="' + claimAction + '"]:not(:disabled)') || mask.querySelector('[data-owner-filter][aria-pressed=true]')).focus({preventScroll:true});
  }
}

async function refreshStatus() {
  refreshing++;
  try { await updateStatus(); }
  finally { refreshing--; }
}

async function updateStatus() {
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
      cloudError = error.message;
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
        if (version === revision && !statuses.has(row.id)) statuses.set(row.id, {error:'状态暂不可用'});
      }
    }
  }
  await Promise.all([next(),next(),next()]);
  if (version === revision) renderMySubmissions({preserveEditor:true});
}

export function refreshOpenMySubmissions() {
  if (!mask?.classList.contains('show') || document.hidden) return;
  renderMySubmissions({preserveEditor:true});
  if (!refreshing && !claimBusy && !inFlight.size && (submissionAccountState().user || ownerRecords().size)) {
    void refreshStatus();
  }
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
