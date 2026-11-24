import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readOwnedRecords } from '../app/local-ownership.js';
import { ownerAction, ownerRecords, saveOwnerRecord } from './owner-records.js';
import { escHtml } from './utils.js';
import { isEntryNsfw, isR18gEntry } from '../app/access.js';

export const COMMUNITY_SUBMISSIONS_KEY = 'fadian-community-submissions-v1';
let mask = null;
let getEntries = () => [];
let openEntry = null;
let openingEntry = false;
let revision = 0;
let editing = null;
const statuses = new Map();
const inFlight = new Set();
const labels = {pending:'待审核', approved:'已公开', rejected:'未通过', deleted:'已移除', hidden:'已下架', withdrawn:'已撤回'};

function records() {
  const all = new Map(readOwnedRecords(COMMUNITY_SUBMISSIONS_KEY).map(row => [row.id, row]));
  for (const [id, row] of ownerRecords()) all.set(id, row);
  return [...all.values()].sort((a,b) => b.createdAt - a.createdAt);
}

function formatDate(value) {
  try { return new Date(value).toLocaleDateString('zh-CN'); } catch { return ''; }
}

function ensureMask() {
  if (mask?.isConnected) return mask;
  mask = document.createElement('div'); mask.id = 'mySubmissionsPanel'; mask.className = 'community-mask community-action-mask';
  mask.hidden = true; mask.setAttribute('role','dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','mySubmissionsTitle');
  mask.innerHTML = '<div class="dialog-panel my-submissions-panel"><button class="ui-press dialog-close" type="button" data-my-submissions-close aria-label="关闭">×</button>' +
    '<h2 id="mySubmissionsTitle">我的投稿</h2><p class="my-submissions-note">凭据保存在当前浏览器，清理浏览器数据后将无法管理这些作品。</p>' +
    '<div class="my-submissions-list"></div><p data-owner-message role="status"></p></div>';
  document.body.appendChild(mask);
  mask.querySelector('[data-my-submissions-close]')?.addEventListener('click', () => closeMask(mask));
  bindBackdropDismiss(mask, () => closeMask(mask));
  configureMask(mask, {onClose: () => { revision++; editing = null; }});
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
  const editButton = event.target.closest('[data-owner-action]');
  if (editButton?.dataset.ownerAction) {
    const record = ownerRecords().get(editButton.dataset.id);
    if (!record || inFlight.has(record.id)) return;
    const action = editButton.dataset.ownerAction;
    if (action === 'cancel') { editing = null; renderMySubmissions(); return; }
    if (action === 'confirm-edit' || action === 'confirm-withdraw') {
      const editingComment = action === 'confirm-edit' ? mask.querySelector('[data-owner-comment]')?.value : undefined;
      inFlight.add(record.id); revision++; editButton.disabled = true;
      try {
        const updated = await ownerAction(record, action === 'confirm-edit' ? 'edit' : 'withdraw', editingComment);
        if (updated.status === 'withdrawn' && record.thumbnail) saveOwnerRecord({...record, thumbnail:''});
        statuses.set(record.id, updated); editing = null;
        document.dispatchEvent(new CustomEvent('community:owner-changed',{detail:{id:record.id,status:updated.status}}));
        showMessage(action === 'confirm-edit' ? '说明已更新' : '投稿已撤回');
      } catch (error) { showMessage(error.message); }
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

function ownerButtons(row, status) {
  if (!row.ownerToken || status === 'withdrawn') return '';
  const btn = (action, label) => '<button type="button" data-owner-action="' + action + '" data-id="' + escHtml(row.id) + '">' + label + '</button>';
  if (editing?.id === row.id) {
    if (editing.action === 'withdraw') return '<small>撤回后将从广场移除。</small>' + btn('confirm-withdraw','确认撤回') + btn('cancel','取消');
    return '<label>作品说明<textarea data-owner-comment maxlength="500">' + escHtml(statuses.get(row.id)?.comment || '') +
      '</textarea></label><small>公开作品修改说明后需重新审核。</small>' + btn('confirm-edit','保存说明') + btn('cancel','取消');
  }
  if (!labels[status]) return btn('refresh','重新查询');
  return (['pending','approved'].includes(status) ? btn('edit','修改说明') : '') + btn('withdraw','撤回');
}

export function renderMySubmissions({ preserveEditor = false } = {}) {
  const list = ensureMask().querySelector('.my-submissions-list');
  const draft = preserveEditor && editing?.action === 'edit' ? list.querySelector('[data-owner-comment]') : null;
  const refocusDraft = draft && document.activeElement === draft;
  const rows = records(), entries = new Map(getEntries().map(entry => [String(entry.id || ''),entry]));
  document.querySelectorAll('[data-my-submissions-count]').forEach(node => {
    node.textContent = rows.length ? String(rows.length) : ''; node.hidden = !rows.length;
  });
  if (!rows.length) { list.innerHTML = '<div class="my-submissions-empty">当前浏览器还没有投稿记录。</div>'; return; }
  list.innerHTML = rows.map(row => {
    const mine = statuses.get(row.id);
    const status = row.ownerToken ? mine?.status : (entries.has(row.id) ? 'approved' : '');
    const text = labels[status] || (row.ownerToken ? (mine?.error || '查询中…') : '尚未公开');
    const readable = status === 'approved' && entries.has(row.id);
    const publicEntry = entries.get(row.id);
    const safePublic = readable && !isEntryNsfw(publicEntry) && !publicEntry.nsfw && !isR18gEntry(publicEntry)
      && !(publicEntry.path || []).some(part => /nsfw|r18/i.test(part));
    const localThumb = row.ownerToken && row.thumbnail?.length <= 24000 && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(row.thumbnail);
    const thumb = (status === 'pending' || safePublic) && localThumb ? row.thumbnail :
      (safePublic && /^https?:\/\//i.test(publicEntry.image || '') ? publicEntry.image : '');
    return '<div class="compose-owner-record"><button type="button" class="ui-press my-submission-item" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      (thumb ? '<img class="compose-owner-thumb" loading="lazy" src="' + escHtml(thumb) + '" alt="">' : '<i class="compose-owner-thumb placeholder" aria-hidden="true">◇</i>') +
      '<span><b>' + escHtml(mine?.title || row.title || '未命名投稿') + '</b><small>' + escHtml(formatDate(row.createdAt)) + '</small></span><em class="state-' +
      escHtml(status || 'unknown') + (readable ? ' is-published' : '') + '">' + escHtml(text) + '</em></button><div class="compose-owner-actions">' +
      (status === 'rejected' && mine?.reason ? '<small>退回原因 · ' + escHtml(mine.reason) + '</small>' : '') + ownerButtons(row,status) + '</div></div>';
  }).join('') + (rows.some(row => !row.ownerToken) ? '<p class="my-submissions-footnote">旧投稿没有管理凭据，只能核对是否仍在公开列表。</p>' : '');
  if (draft) {
    const replacement = list.querySelector('[data-owner-comment]');
    if (replacement) {
      replacement.replaceWith(draft);
      if (refocusDraft) draft.focus({ preventScroll: true });
    }
  }
}

async function refreshStatus() {
  const version = ++revision, queue = [...ownerRecords().values()];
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
  if (version === revision && !editing) renderMySubmissions();
}

export function openMySubmissions(trigger = document.activeElement, options = {}) {
  editing = null; renderMySubmissions(); showMessage('');
  openMask(ensureMask(), trigger, options);
  if (ownerRecords().size) void refreshStatus();
}

export function initMySubmissions(options = {}) {
  getEntries = typeof options.getEntries === 'function' ? options.getEntries : getEntries;
  openEntry = typeof options.openEntry === 'function' ? options.openEntry : openEntry;
  renderMySubmissions();
}
