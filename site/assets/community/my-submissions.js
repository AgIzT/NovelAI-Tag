import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readOwnedRecords } from '../app/local-ownership.js';
import { claimOutcomeLabel, claimOwnerRecords, ownerAction, ownerRecords, pendingClaimRecords, saveOwnerRecord } from './owner-records.js';
import { listAccountSubmissions } from '../app/account-client.js';
import { effectiveDisplayName } from '../app/account-profile.js';
import { loginForSubmissions, submissionAccountState } from '../app/account-slots.js';
import { escHtml } from './utils.js';
import { COMMUNITY_CATEGORIES } from './constants.js';
import { bylineAvatarHtml } from './compose-display.js';
import { isEntryNsfw, isR18gEntry } from '../app/access.js';
import { animateUi } from '../app/ui-motion.js';
import { COMMUNITY_REFRESH_MS, communitySource } from '../app/community-codex.js';
import { state } from '../app/state.js';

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
// 正在请求的稿 → 动作名；那个动作的按钮转圈，同一篇的其它按钮停用。
const inFlight = new Map();
// 刚请求人工复审成功的稿 → 开始打勾的时刻。动画播放期间面板重绘（广场刷新会紧接着重绘一次）就从已播的进度接着播，
// 过了这段时间只显示静态结果。修改的申诉用「id:amend」。
const freshAppeals = new Map();
const APPEAL_FX_MS = 1000;
// 刚保存、撤回、放弃修改的那张卡闪一下；重绘时同样接着已播的进度。
const flashes = new Map();
const FLASH_MS = 900;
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

// 编辑：待审核的稿全部可改（含提示词）；已公开的稿分类、封面、署名立即生效，标题、话题标签、创作说明另存修改等审核。
const TEXT_FIELDS = ['title', 'tags', 'comment'];
const INSTANT_FIELDS = ['category', 'coverIndex', 'anonymous'];
const FULL_FIELDS = [...TEXT_FIELDS, ...INSTANT_FIELDS, 'prompt', 'negative'];
const FIELD_NAMES = {title:'标题', tags:'话题标签', comment:'创作说明', category:'分类', coverIndex:'封面', anonymous:'署名',
  prompt:'正向提示词', negative:'负面提示词'};
const AMENDMENT_STAGES = {machine:'等待机审', manual:'等待人工审核', appeal:'人工复审中'};
const LOCK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></svg>';
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fieldNames = keys => keys.map(key => FIELD_NAMES[key]).join('、');

function splitTags(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[,，]/)) {
    const tag = part.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

// 和服务器的规整一致：标题留空按分类自动命名，话题标签去重。
function normalizeDraft(draft) {
  const autoTitle = draft.category.endsWith('分享') ? draft.category : draft.category + '分享';
  return {
    title: draft.title.trim().replace(/\s+/g, ' ') || autoTitle, tags: splitTags(draft.tags), comment: draft.comment.trim(),
    category: draft.category, coverIndex: draft.coverIndex, anonymous: draft.anonymous,
    prompt: draft.prompt.trim(), negative: draft.negative.trim(),
  };
}

function draftFrom(data) {
  return {title:data.fields.title || '', tags:(data.fields.tags || []).join(', '), comment:data.fields.comment || '',
    category:data.fields.category, coverIndex:data.fields.coverIndex, anonymous:data.fields.anonymous,
    prompt:data.prompt || '', negative:data.negative || ''};
}

function editChanges() {
  const {data} = editing;
  const now = normalizeDraft(editing.draft), start = normalizeDraft(editing.start);
  const keys = (data.scope === 'full' ? FULL_FIELDS : [...TEXT_FIELDS, ...INSTANT_FIELDS])
    .filter(key => key !== 'anonymous' || data.canByline);
  const fromStart = keys.filter(key => !sameValue(now[key], start[key]));
  const textDiff = data.published ? TEXT_FIELDS.filter(key => !sameValue(now[key], data.published[key])) : [];
  return {now, fromStart, textDiff, instant:INSTANT_FIELDS.filter(key => fromStart.includes(key)),
    textEdited:TEXT_FIELDS.some(key => fromStart.includes(key))};
}

// 编辑区底部那句：只在已公开的稿上说改完怎么生效。
function editNote(changes, amendment) {
  if (editing.data.scope !== 'amend' || !changes.fromStart.length) return {text:'', review:false};
  const parts = [];
  if (changes.instant.length) parts.push(fieldNames(changes.instant) + '保存后立即生效');
  if (changes.textEdited && changes.textDiff.length) parts.push(fieldNames(changes.textDiff) + '审核通过后更新，期间广场显示原版');
  else if (changes.textEdited && amendment) parts.push('文字改回原版，保存后' + (amendment.state === 'pending' ? '撤销待审核的修改' : '清除未通过的修改'));
  return {text:parts.length ? parts.join('；') + '。' : '', review:changes.textEdited && changes.textDiff.length > 0};
}

// 发给服务器的只有改过的那几项。
function editPayload(changes) {
  const out = {};
  for (const key of changes.fromStart) {
    if (key === 'title') out.title = editing.draft.title.trim();
    else if (key === 'prompt' || key === 'negative') out[key] = editing.draft[key];
    else out[key] = changes.now[key];
  }
  return out;
}

function editErrors(changes) {
  const {limits, scope} = editing.data;
  return {
    tags: changes.now.tags.length > limits.tags ? '话题标签最多 ' + limits.tags + ' 个' : '',
    prompt: scope === 'full' && !changes.now.prompt ? '正向提示词不能为空' : '',
  };
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 动效播放期间重绘：负的延迟让新节点从已播的进度接着播。
function fxElapsed(map, key, duration) {
  const elapsed = map.has(key) ? performance.now() - map.get(key) : Infinity;
  if (elapsed > duration) map.delete(key);
  return elapsed <= duration ? Math.round(elapsed) : -1;
}

function actionButton(row, action, label, extra = '') {
  const busy = inFlight.has(row.id);
  const waiting = inFlight.get(row.id) === action;
  return '<button type="' + (action === 'save' ? 'submit' : 'button') + '" class="ui-press' + (extra ? ' ' + extra : '') +
    '" data-owner-action="' + action + '" data-id="' + escHtml(row.id) + '"' +
    (waiting ? ' aria-busy="true" aria-disabled="true"' : busy ? ' disabled' : '') + '>' +
    (waiting ? '<span class="ui-loader" aria-hidden="true"></span>' : '') + label + '</button>';
}

function counter(length, max) {
  return '<span class="owner-edit-count' + (length > max ? ' is-over' : '') + '">' + length + '/' + max + '</span>';
}

function editImage(src) {
  return src ? '<img src="' + escHtml(src) + '" alt="" loading="lazy" decoding="async">' : '';
}

// 编辑区：展开在那一篇的卡片里。待审核多出两段提示词；锁定区只看不改。
function editorHtml(row) {
  const {data, draft} = editing;
  const full = data.scope === 'full';
  const head = (key, label, inputId) => '<div class="owner-edit-head">' +
    (inputId ? '<label for="' + inputId + '">' + label + '</label>' : '<b>' + label + '</b>') +
    '<i class="owner-edit-mark" data-mark="' + key + '" hidden>已修改</i>' + (inputId ? '<span data-count="' + key + '"></span>' : '') + '</div>';
  const covers = data.images.length > 1 ? '<div class="sub-field">' + head('coverIndex', '封面') +
    '<div class="owner-edit-covers" role="group" aria-label="选择封面">' + data.images.map((src, index) =>
      '<button type="button" class="owner-edit-cover" data-cover="' + index + '" aria-pressed="' + (draft.coverIndex === index) +
      '" aria-label="第 ' + (index + 1) + ' 张设为封面">' + (editImage(src) || '<span>' + (index + 1) + '</span>') + '<i>封面</i></button>').join('') +
    '</div></div>' : '';
  const prompts = full ? '<div class="sub-field">' + head('prompt', '正向提示词', 'ownerEditPrompt') +
    '<textarea id="ownerEditPrompt" class="sleek-scroll mono" data-field="prompt" rows="4" maxlength="' + data.limits.prompt + '">' + escHtml(draft.prompt) + '</textarea>' +
    '<p class="owner-edit-error" data-error="prompt"></p></div>' +
    '<div class="sub-field">' + head('negative', '负面提示词', 'ownerEditNegative') +
    '<textarea id="ownerEditNegative" class="sleek-scroll mono" data-field="negative" rows="3" maxlength="' + data.limits.negative + '">' + escHtml(draft.negative) + '</textarea></div>' : '';
  const user = submissionAccountState().user;
  const byline = data.canByline && user ? '<div class="sub-field">' + head('anonymous', '署名') +
    '<div class="owner-edit-seg" role="group" aria-label="署名方式">' +
    '<button type="button" data-anon="0" aria-pressed="' + !draft.anonymous + '">' + bylineAvatarHtml(user, false) +
    escHtml(effectiveDisplayName(user.displayName, user.uid) || '已登录账号') + '</button>' +
    '<button type="button" data-anon="1" aria-pressed="' + draft.anonymous + '"><span class="owner-edit-anon" aria-hidden="true">?</span>匿名</button>' +
    '</div></div>' : '';
  const characters = data.characters ? '<div><h4>角色提示词</h4><p>' + data.characters + ' 组</p></div>' : '';
  const lockedTitle = full ? (data.characters ? '例图与角色提示词' : '例图') : '提示词与例图';
  const lockedNote = full ? (data.characters ? '要换例图或角色提示词，撤回后重新投稿。' : '要换例图，撤回后重新投稿。') : '要换提示词或例图，撤回后重新投稿。';
  const locked = '<details class="owner-edit-locked"><summary>' + LOCK_SVG + lockedTitle + '<small>不能修改</small></summary><div class="owner-edit-locked-body">' +
    '<div><h4>例图 ' + data.images.length + ' 张</h4><div class="owner-edit-locked-imgs">' + data.images.map(src => '<span>' + editImage(src) + '</span>').join('') + '</div></div>' +
    (full ? '' : '<div><h4>正向提示词</h4><pre>' + escHtml(data.prompt) + '</pre></div>' +
      (data.negative ? '<div><h4>负面提示词</h4><pre>' + escHtml(data.negative) + '</pre></div>' : '')) +
    characters + '<p>' + lockedNote + '</p></div></details>';
  return '<form class="owner-edit" data-edit-form data-id="' + escHtml(row.id) + '" novalidate>' + covers +
    '<div class="sub-field">' + head('title', '作品标题', 'ownerEditTitle') +
    '<input type="text" id="ownerEditTitle" data-field="title" maxlength="' + data.limits.title + '" placeholder="留空时自动命名" value="' + escHtml(draft.title) + '"></div>' +
    '<div class="sub-field">' + head('category', '内容分类') + '<div class="sub-cat-list" role="group" aria-label="内容分类">' +
    COMMUNITY_CATEGORIES.map(cat => '<button type="button" class="sub-cat ui-press' + (draft.category === cat ? ' active' : '') + '" data-cat="' + escHtml(cat) +
      '" aria-pressed="' + (draft.category === cat) + '">' + escHtml(cat) + '</button>').join('') + '</div></div>' +
    '<div class="sub-field">' + head('tags', '话题标签', 'ownerEditTags') +
    '<input type="text" id="ownerEditTags" data-field="tags" maxlength="200" placeholder="多个标签用逗号分隔" value="' + escHtml(draft.tags) + '"><p class="owner-edit-error" data-error="tags"></p></div>' +
    '<div class="sub-field">' + head('comment', '创作说明', 'ownerEditComment') +
    '<textarea id="ownerEditComment" class="sleek-scroll" data-field="comment" rows="3" maxlength="' + data.limits.comment + '" placeholder="写点生成思路或参数心得（可选）">' + escHtml(draft.comment) + '</textarea></div>' +
    prompts + byline + locked +
    '<div class="owner-edit-foot"><small data-edit-note></small><div class="compose-owner-actions"></div></div></form>';
}

// 打字时只刷新计数、已修改标记、底部说明和保存按钮，不重绘整张卡。
function syncEditor() {
  const form = mask?.querySelector('[data-edit-form]');
  if (!form || !editing?.data || form.dataset.id !== editing.id) return;
  const {data, draft} = editing;
  const changes = editChanges(), errors = editErrors(changes);
  const count = (key, length, max) => { const el = form.querySelector('[data-count="' + key + '"]'); if (el) el.innerHTML = counter(length, max); };
  count('title', draft.title.length, data.limits.title);
  count('tags', changes.now.tags.length, data.limits.tags);
  count('comment', draft.comment.length, data.limits.comment);
  count('prompt', draft.prompt.length, data.limits.prompt);
  count('negative', draft.negative.length, data.limits.negative);
  form.querySelectorAll('[data-error]').forEach(el => { el.textContent = errors[el.dataset.error] || ''; });
  form.querySelectorAll('[data-mark]').forEach(mark => { mark.hidden = !changes.fromStart.includes(mark.dataset.mark); });
  const note = editNote(changes, editing.amendment);
  const noteEl = form.querySelector('[data-edit-note]');
  noteEl.textContent = note.text;
  noteEl.classList.toggle('is-review', note.review);
  const busy = inFlight.has(editing.id);
  if (form.dataset.busy !== String(busy)) {
    form.dataset.busy = String(busy);
    const row = {id:editing.id};
    form.querySelector('.owner-edit-foot .compose-owner-actions').innerHTML = actionButton(row, 'cancel', '取消') + actionButton(row, 'save', '保存修改', 'owner-edit-save');
    form.querySelectorAll('[data-field]').forEach(field => { field.readOnly = busy; });
    form.querySelectorAll('[data-cat], [data-cover], [data-anon]').forEach(button => { button.disabled = busy; });
  }
  const save = form.querySelector('[data-owner-action="save"]');
  if (!busy) save.disabled = !changes.fromStart.length || Object.values(errors).some(Boolean);
}

function pickEditOption(button) {
  const {draft} = editing;
  if ('cat' in button.dataset) draft.category = button.dataset.cat;
  else if ('cover' in button.dataset) draft.coverIndex = Number(button.dataset.cover);
  else draft.anonymous = button.dataset.anon === '1';
  button.parentElement.querySelectorAll('button').forEach(item => {
    item.setAttribute('aria-pressed', String(item === button));
    if ('cat' in item.dataset) item.classList.toggle('active', item === button);
  });
  syncEditor();
}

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
  mask.addEventListener('input', event => {
    const field = event.target.closest?.('[data-edit-form] [data-field]');
    if (!field || !editing?.draft) return;
    editing.draft[field.dataset.field] = field.value;
    syncEditor();
  });
  mask.addEventListener('submit', event => {
    const form = event.target.closest('[data-edit-form]');
    if (!form) return;
    event.preventDefault();
    const record = records().find(row => row.id === form.dataset.id);
    const save = form.querySelector('[data-owner-action="save"]');
    if (record && save && !save.disabled && save.getAttribute('aria-disabled') !== 'true') void saveEdit(record);
  });
  mask.addEventListener('keydown', event => {
    if (isGlobalShortcutBlocked(event, mask) || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      // 有展开的编辑区或撤回确认，先收起；保存途中不动。
      if (editing) { if (!inFlight.has(editing.id)) cancelEditing(); }
      else closeMask(mask);
    } else trapFocus(event, mask);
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
  const option = event.target.closest('[data-edit-form] :is([data-cat], [data-cover], [data-anon])');
  if (option && ['cat', 'cover', 'anon'].some(key => key in option.dataset)) {
    if (!option.disabled && editing?.draft) pickEditOption(option);
    return;
  }
  const actionTarget = event.target.closest('[data-owner-action]');
  if (actionTarget?.dataset.ownerAction) {
    const action = actionTarget.dataset.ownerAction;
    // 保存交给表单的 submit。
    if (action === 'save' || actionTarget.getAttribute('aria-disabled') === 'true') return;
    const record = records().find(row => row.id === actionTarget.dataset.id);
    if (!record || inFlight.has(record.id)) return;
    showMessage('');
    if (action === 'cancel') { cancelEditing(); return; }
    if (action === 'refresh') { await refreshStatus(); return; }
    if (action === 'edit') { await openEditor(record); return; }
    if (action === 'withdraw') {
      editing = {id:record.id, action}; renderMySubmissions();
      const confirm = mask.querySelector('[data-owner-action="confirm-withdraw"]');
      confirm?.focus();
      animateUi(confirm?.closest('.compose-owner-actions'), [{ opacity: .55, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }]);
      return;
    }
    if (['confirm-withdraw', 'appeal', 'discard'].includes(action)) await runOwnerAction(record, action);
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

const currentMine = record => record.accountOwned ? record : statuses.get(record.id);

function focusRowAction(id, action) {
  mask?.querySelector('[data-id="' + CSS.escape(id) + '"][data-owner-action="' + action + '"]:not(:disabled)')?.focus({preventScroll:true});
}

function cancelEditing() {
  if (!editing) return;
  const {id, action} = editing;
  editing = null; renderMySubmissions();
  focusRowAction(id, action === 'withdraw' ? 'withdraw' : 'edit');
}

// 编辑先向服务器取当前值：公开稿有修改就从修改接着改。
async function openEditor(record) {
  const userId = accountId;
  editing = {id:record.id, action:'edit', loading:true};
  inFlight.set(record.id, 'edit');
  renderMySubmissions();
  try {
    const data = await ownerAction(record, 'draft');
    if (accountId !== userId || editing?.id !== record.id || !editing.loading) return;
    const start = draftFrom(data);
    editing = {id:record.id, action:'edit', data, start, draft:{...start}, amendment:currentMine(record)?.amendment || null};
  } catch (error) {
    if (editing?.id === record.id && editing.loading) editing = null;
    if (accountId === userId) showMessage(error.message);
  } finally {
    inFlight.delete(record.id);
    if (mask.classList.contains('show')) renderMySubmissions();
  }
  if (editing?.data && editing.id === record.id) {
    const form = mask.querySelector('[data-edit-form]');
    form?.querySelector('#ownerEditTitle')?.focus({preventScroll:true});
    form?.scrollIntoView({block:'nearest', behavior:reducedMotion() ? 'auto' : 'smooth'});
    animateUi(form, [{ opacity: .55, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }]);
  }
}

// 回执并进本机状态和账号列表，再通知广场刷新。
function applyOwnerUpdate(record, updated) {
  const local = ownerRecords().get(record.id);
  if (updated.status === 'withdrawn' && local?.thumbnail) saveOwnerRecord({...local, thumbnail:''});
  if (local) statuses.set(record.id, updated);
  if (cloudRows) cloudRows = cloudRows.map(row => row.id === record.id ? {...row, ...updated} : row);
  document.dispatchEvent(new CustomEvent('community:owner-changed',{detail:{id:record.id,status:updated.status}}));
}

async function saveEdit(record) {
  if (!editing?.data || editing.id !== record.id || inFlight.has(record.id)) return;
  const changes = editChanges();
  if (!changes.fromStart.length || Object.values(editErrors(changes)).some(Boolean)) return;
  const userId = accountId, editor = editing, {scope} = editing.data;
  const message = scope === 'amend' && changes.textEdited
    ? (changes.textDiff.length ? '已提交修改' : editor.amendment?.state === 'pending' ? '已撤销修改' : '已保存修改') : '已保存修改';
  inFlight.set(record.id, 'save'); revision++; showMessage('');
  renderMySubmissions({preserveEditor:true});
  let saved = false;
  try {
    const updated = await ownerAction(record, 'edit', {fields:editPayload(changes)});
    if (accountId !== userId) return;
    applyOwnerUpdate(record, updated);
    if (editing === editor) editing = null;
    if (!reducedMotion()) flashes.set(record.id, performance.now());
    showMessage(message);
    saved = true;
  } catch (error) { if (accountId === userId) showMessage(error.message); }
  finally { inFlight.delete(record.id); renderMySubmissions({preserveEditor:true}); }
  if (!saved) return;
  if (!editing) focusRowAction(record.id, 'edit');
  // 换了封面：账号列表里的缩图要重新取。
  if (changes.fromStart.includes('coverIndex') && record.accountOwned) void refreshStatus();
}

async function runOwnerAction(record, action) {
  const userId = accountId;
  const appealKey = currentMine(record)?.status === 'approved' ? record.id + ':amend' : record.id;
  inFlight.set(record.id, action); revision++;
  renderMySubmissions({preserveEditor:true});
  try {
    const updated = await ownerAction(record, action === 'confirm-withdraw' ? 'withdraw' : action);
    if (accountId !== userId) return;
    applyOwnerUpdate(record, updated);
    if (editing?.id === record.id) editing = null;
    if (!reducedMotion()) {
      if (action === 'appeal') freshAppeals.set(appealKey, performance.now());
      flashes.set(record.id, performance.now());
    }
    showMessage({appeal:'已请求人工复审', discard:'已放弃修改', 'confirm-withdraw':'投稿已撤回'}[action]);
  } catch (error) { if (accountId === userId) showMessage(error.message); }
  finally { inFlight.delete(record.id); renderMySubmissions({preserveEditor:true}); }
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
  const btn = (action, label) => actionButton(row, action, label);
  if (editing?.id === row.id && editing.action === 'withdraw') {
    return '<small>撤回后将从广场移除。</small>' + btn('confirm-withdraw','确认撤回') + btn('cancel','取消');
  }
  if (!labels[status]) return btn('refresh','重新查询');
  const mine = row.accountOwned ? row : statuses.get(row.id);
  const aiRejected = status === 'rejected' ? mine?.aiRejected : status === 'approved' && mine?.amendment?.aiRejected;
  const appeal = aiRejected ? btn('appeal','请求人工复审') : '';
  const edit = ['pending','approved'].includes(status) ? btn('edit','编辑') : '';
  const discard = status === 'approved' && mine?.amendment ? btn('discard','放弃修改') : '';
  return appeal + edit + discard + btn('withdraw','撤回');
}

function appealState(key, at) {
  const elapsed = fxElapsed(freshAppeals, key, APPEAL_FX_MS);
  const fresh = elapsed >= 0 ? ' is-fresh" style="--appeal-elapsed:' + elapsed + 'ms' : '';
  return '<div class="owner-appeal-state"><span class="owner-appeal-done' + fresh + '">' + CHECK_SVG + '已请求人工复审</span>' +
    (formatDate(at) ? '<small>' + escHtml(formatDate(at)) + '</small>' : '') + '</div>';
}

// 公开稿的修改：待审核、未通过。广场一直显示原版。
function amendmentNote(row, amendment) {
  const reason = amendment.reason ? '<p>理由：' + escHtml(amendment.reason) + '</p>' : '';
  if (amendment.state === 'rejected') {
    if (amendment.aiRejected) {
      return '<div class="owner-revision is-rejected"><b>修改被 AI 机审退回，未经人工审核</b>' + reason +
        '<small>广场显示原版。如果认为 AI 误判，请点击下方请求人工复审</small></div>';
    }
    return '<div class="owner-revision is-rejected"><b>修改未通过</b>' + reason + '<small>广场显示原版。</small></div>';
  }
  const stage = AMENDMENT_STAGES[amendment.stage];
  return '<div class="owner-revision"><b>修改待审核' + (stage ? ' · ' + stage : '') + '</b><p>' + escHtml(fieldNames(amendment.fields)) + '</p>' +
    '<small>广场显示原版，审核通过后更新。</small></div>' +
    (amendment.stage === 'appeal' && amendment.appealedAt ? appealState(row.id + ':amend', amendment.appealedAt) : '');
}

// 审核进度说明和退回理由。AI 自动退回的单独成块，下面就是「请求人工复审」。
function reviewNote(row, mine, status) {
  const reason = mine?.reason ? '理由：' + escHtml(mine.reason) : '';
  if (status === 'rejected' && mine?.aiRejected) {
    return '<div class="owner-ai-review"><b>AI 机审未通过退回，未经人工审核</b>' + (reason ? '<p>' + reason + '</p>' : '') +
      '<small>如果认为 AI 误判，请点击下方请求人工复审</small></div>';
  }
  if (status === 'rejected') return reason ? '<small>' + reason + '</small>' : '';
  if (status === 'approved' && mine?.amendment) return amendmentNote(row, mine.amendment);
  if (status === 'pending' && mine?.appealedAt && (mine.stage || 'appeal') === 'appeal') return appealState(row.id, mine.appealedAt);
  const note = STAGE_NOTES[status + ':' + (mine?.stage || '')];
  return note ? '<small>' + escHtml(note) + '</small>' : '';
}

// 「待审核」也列出有修改在等审核的公开稿。
function matchesFilter(status, mine) {
  if (!filter) return true;
  if (filter === 'pending') return status === 'pending' || (status === 'approved' && mine?.amendment?.state === 'pending');
  return status === filter;
}

export function renderMySubmissions({ preserveEditor = false } = {}) {
  const list = ensureMask().querySelector('.my-submissions-list');
  const focused = document.activeElement;
  const ownerButton = focused?.closest('[data-owner-action], [data-my-submission-id]');
  const claimAction = focused?.dataset.claimAction;
  paintAccountControls();
  // 重绘时把正在编辑的表单节点原样搬回去，光标、选区和滚动位置都不丢。
  const form = preserveEditor && editing?.data ? list.querySelector('[data-edit-form]') : null;
  const focusInForm = form?.contains(focused) ? focused : null;
  const rows = records(), entries = new Map(getEntries().map(entry => [String(entry.id ?? ''),entry]));
  // NSFW 区开着时，账号稿标出投在哪个区；开了 NSFW 内容才显示 NSFW 稿的缩略图。
  const zoneOpen = communitySource.peek()?.communityFeatures?.nsfwZone === true;
  const nsfwVisible = zoneOpen && state.allowNsfw;
  document.querySelectorAll('[data-my-submissions-count]').forEach(node => {
    node.textContent = rows.length ? String(rows.length) : ''; node.hidden = !rows.length;
  });
  const managed = rows.filter(row => row.ownerToken || row.accountOwned);
  const legacy = rows.filter(row => !row.ownerToken && !row.accountOwned);
  const cards = managed.map(row => {
    const mine = row.accountOwned ? row : statuses.get(row.id);
    const status = mine?.status;
    let isEditing = Boolean(editing?.data && editing.id === row.id);
    // 编辑途中审核状态变了（例如待审核刚被通过），可改范围跟着变，收起让作者重开。
    if (isEditing && labels[status] && status !== editing.data.status && !inFlight.has(row.id)) {
      editing = null; isEditing = false;
      showMessage('审核状态刚刚变化，修改未保存，重新点「编辑」');
    }
    if (isEditing) editing.amendment = mine?.amendment || null;
    if (!matchesFilter(status, mine)) return '';
    const text = stateLabel(status, mine) || mine?.error || '查询中…';
    const readable = status === 'approved' && entries.has(row.id);
    const publicEntry = entries.get(row.id);
    const safePublic = readable && !isR18gEntry(publicEntry) && (nsfwVisible || (!isEntryNsfw(publicEntry) && !publicEntry.nsfw
      && !(publicEntry.path || []).some(part => /nsfw|r18/i.test(part))));
    const localThumb = row.accountOwned ? row.localThumbnail : row.thumbnail;
    const safeThumb = row.ownerToken && localThumb?.length <= 24000 && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(localThumb);
    const privateThumb = row.accountOwned && (!row.nsfw || nsfwVisible) && (status === 'pending' || safePublic)
      && /^(?:https:\/\/|\/(?!\/))/.test(row.thumbnail || '') ? row.thumbnail : '';
    const thumb = privateThumb || ((status === 'pending' || safePublic) && !row.nsfw && safeThumb ? localThumb :
      (safePublic && /^https?:\/\//i.test(publicEntry.image || '') ? publicEntry.image : ''));
    const zoneLabel = zoneOpen && row.accountOwned
      ? (row.nsfw ? (row.zoneMovedAt ? '已改投到 NSFW 区' : 'NSFW 区') : '常规区') : '';
    const flash = fxElapsed(flashes, row.id, FLASH_MS);
    return '<div class="compose-owner-record' + (isEditing ? ' is-editing' : '') +
      (flash >= 0 ? ' is-flash" style="--flash-elapsed:' + flash + 'ms' : '') + '">' +
      '<button type="button" class="ui-press my-submission-item" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      (thumb ? '<img class="compose-owner-thumb" loading="lazy" src="' + escHtml(thumb) + '" alt="">' : '<i class="compose-owner-thumb placeholder" aria-hidden="true">◇</i>') +
      '<span><b>' + escHtml(mine?.title || row.title || '未命名投稿') + '</b><small>' + escHtml([formatDate(row.createdAt), zoneLabel, row.accountOwned ? '已同步' : '仅本机凭据'].filter(Boolean).join(' · ')) + '</small></span><em class="state-' +
      escHtml(status || 'unknown') + (readable ? ' is-published' : '') + '">' + escHtml(text) + '</em></button>' +
      (isEditing ? editorHtml(row) : '<div class="compose-owner-actions">' + reviewNote(row, mine, status) + ownerButtons(row,status) + '</div>') + '</div>';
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
  if (form && editing?.data) {
    const replacement = list.querySelector('[data-edit-form]');
    if (replacement?.dataset.id === form.dataset.id) {
      replacement.replaceWith(form);
      if (focusInForm?.isConnected) focusInForm.focus({ preventScroll: true });
    }
  }
  syncEditor();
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
