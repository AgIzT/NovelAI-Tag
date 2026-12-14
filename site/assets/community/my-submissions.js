import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { forgetOwnedRecord, readOwnedRecords } from '../app/local-ownership.js';
import { claimOutcomeLabel, claimOwnerRecords, forgetOwnerRecord, ownerAction, ownerRecords, pendingClaimRecords, saveOwnerRecord } from './owner-records.js';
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
let openSubmit = null;
let openingEntry = false;
let revision = 0;
let editing = null;
let drawerId = '';
let previewIndex = 0;
let filter = '';
let zoneFilter = '';
let sortBy = 'newest';
let searchQuery = '';
let lastMessage = '';
let lastMessageTone = '';
let accountId = null;
let cloudRows = null;
let cloudError = '';
let claimBusy = false;
let claimReport = [];
let refreshTimer;
let refreshing = 0;
const statuses = new Map();
// 抽屉查看态按需缓存待审稿的草稿（用于显示正向/负面提示词与多图）；关闭弹窗或切号时清空。
const draftCache = new Map();
const draftLoading = new Set();
// 正在请求的稿 → 动作名；那个动作的按钮转圈，同一篇的其它按钮停用。
const inFlight = new Map();
// 刚请求人工复审成功的稿 → 开始打勾的时刻。重绘时从已播进度接着播；修改的申诉用「id:amend」。
const freshAppeals = new Map();
const APPEAL_FX_MS = 1000;
// 刚保存、撤回、放弃修改的那张卡闪一下；重绘时同样接着已播的进度。
const flashes = new Map();
const FLASH_MS = 900;

const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.6 6.5 11.7 12.8 4.6"/></svg>';
const LOCK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></svg>';
const REFRESH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
const SEARCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

const labels = { pending: '待审核', approved: '已公开', rejected: '未通过', deleted: '已移除', hidden: '已下架', withdrawn: '已撤回', merged: '已合并' };
const STAGE_LABELS = {
  pending: { machine: '等待机审', held: '转人工审核', manual: '等待人工审核', appeal: '人工复审中' },
  rejected: { ai: 'AI 机审退回', manual: '人工审核退回', appeal: '复审未通过' },
};
const STAGE_NOTES = {
  'pending:machine': 'AI 机审后自动公开、退回，或转人工审核。',
  'pending:held': 'AI 机审没有直接通过，已转给维护者人工审核。',
  'pending:manual': '维护者人工审核后公开或退回。',
  'approved:ai': 'AI 机审通过',
  'approved:manual': '人工审核通过',
  'approved:appeal': '人工复审通过',
  'hidden:': '维护者已下架，广场不再显示。',
  'withdrawn:': '已撤回，广场不再显示。',
};

// 编辑：待审核的稿全部可改（含提示词）；已公开的稿分类、封面、署名立即生效，标题、话题标签、创作说明另存修改等审核。
const TEXT_FIELDS = ['title', 'tags', 'comment'];
const INSTANT_FIELDS = ['category', 'coverIndex', 'anonymous'];
const FULL_FIELDS = [...TEXT_FIELDS, ...INSTANT_FIELDS, 'prompt', 'negative'];
const FIELD_NAMES = {
  title: '标题', tags: '话题标签', comment: '创作说明', category: '分类',
  coverIndex: '封面', anonymous: '署名', prompt: '正向提示词', negative: '负面提示词',
};
const AMENDMENT_STAGES = { machine: '等待机审', manual: '等待人工审核', appeal: '人工复审中' };

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fieldNames = keys => (keys || []).map(key => FIELD_NAMES[key]).filter(Boolean).join('、');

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
    title: draft.title.trim().replace(/\s+/g, ' ') || autoTitle,
    tags: splitTags(draft.tags),
    comment: draft.comment.trim(),
    category: draft.category,
    coverIndex: draft.coverIndex,
    anonymous: draft.anonymous,
    prompt: draft.prompt.trim(),
    negative: draft.negative.trim(),
  };
}

function draftFrom(data) {
  return {
    title: data.fields.title || '',
    tags: (data.fields.tags || []).join(', '),
    comment: data.fields.comment || '',
    category: data.fields.category,
    coverIndex: data.fields.coverIndex,
    anonymous: data.fields.anonymous,
    prompt: data.prompt || '',
    negative: data.negative || '',
  };
}

function editChanges() {
  const { data } = editing;
  const now = normalizeDraft(editing.draft), start = normalizeDraft(editing.start);
  const keys = (data.scope === 'full' ? FULL_FIELDS : [...TEXT_FIELDS, ...INSTANT_FIELDS])
    .filter(key => key !== 'anonymous' || data.canByline);
  const fromStart = keys.filter(key => !sameValue(now[key], start[key]));
  const textDiff = data.published ? TEXT_FIELDS.filter(key => !sameValue(now[key], data.published[key])) : [];
  return {
    now, fromStart, textDiff,
    instant: INSTANT_FIELDS.filter(key => fromStart.includes(key)),
    textEdited: TEXT_FIELDS.some(key => fromStart.includes(key)),
  };
}

// 抽屉底栏提示：未改时说明生效范围，改动后实时指出哪些即时生效、哪些进入审核。
function editNote(changes, amendment) {
  if (editing.data.scope !== 'amend') return { text: '保存后重新进入审核。', review: false };
  if (!changes.fromStart.length) {
    const instant = INSTANT_FIELDS.filter(key => (key !== 'coverIndex' || editing.data.images.length > 1) && (key !== 'anonymous' || editing.data.canByline));
    return { text: fieldNames(instant) + '保存后立即生效；' + fieldNames(TEXT_FIELDS) + '审核通过后更新。', review: false };
  }
  const parts = [];
  if (changes.instant.length) parts.push(fieldNames(changes.instant) + '保存后立即生效');
  if (changes.textEdited && changes.textDiff.length) parts.push(fieldNames(changes.textDiff) + '审核通过后更新，期间广场显示原版');
  else if (changes.textEdited && amendment) parts.push('文字改回原版，保存后' + (amendment.state === 'pending' ? '撤销待审核的修改' : '清除未通过的修改'));
  return { text: parts.length ? parts.join('；') + '。' : '', review: changes.textEdited && changes.textDiff.length > 0 };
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
  const { limits, scope } = editing.data;
  return {
    tags: changes.now.tags.length > limits.tags ? '话题标签最多 ' + limits.tags + ' 个' : '',
    prompt: scope === 'full' && !changes.now.prompt ? '正向提示词不能为空' : '',
  };
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// 动效播放期间重绘：负的延迟让新节点从已播的进度接着播。
function fxElapsed(map, key, duration) {
  const elapsed = map.has(key) ? performance.now() - map.get(key) : Infinity;
  if (elapsed > duration) map.delete(key);
  return elapsed <= duration ? Math.round(elapsed) : -1;
}

function actionButton(row, action, label, extra = '', attrs = '') {
  const busy = inFlight.has(row.id);
  const waiting = inFlight.get(row.id) === action;
  return '<button type="' + (action === 'save' ? 'submit' : 'button') + '" class="ui-press msb-btn' + (extra ? ' ' + extra : '') +
    '" data-owner-action="' + action + '" data-id="' + escHtml(row.id) + '"' +
    (action === 'save' ? ' form="ownerEditForm"' : '') +
    (waiting ? ' aria-busy="true" aria-disabled="true"' : busy ? ' disabled' : '') +
    (attrs ? ' ' + attrs : '') + '>' +
    (waiting ? '<span class="ui-loader" aria-hidden="true"></span>' : '') + label + '</button>';
}

function counter(length, max) {
  return '<span class="owner-edit-count' + (length > max ? ' is-over' : '') + '">' + length + '/' + max + '</span>';
}

function editImage(src) {
  return src ? '<img src="' + escHtml(src) + '" alt="" loading="lazy" decoding="async">' : '';
}

function formatDate(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  try { return new Date(time).toLocaleDateString('zh-CN'); } catch { return ''; }
}

function formatShortDate(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  const date = new Date(time);
  return (date.getMonth() + 1) + '/' + date.getDate();
}

function stateLabel(status, mine) {
  const stage = mine?.stage || (status === 'rejected' && mine?.aiRejected ? 'ai' : '');
  return STAGE_LABELS[status]?.[stage] || labels[status];
}

function currentMine(record) {
  return record.accountOwned ? record : statuses.get(record.id);
}

function records() {
  const all = new Map(readOwnedRecords(COMMUNITY_SUBMISSIONS_KEY).map(row => [row.id, row]));
  for (const [id, row] of ownerRecords()) all.set(id, row);
  if (submissionAccountState().user?.id === accountId) {
    for (const row of cloudRows || []) {
      const local = all.get(row.id);
      all.set(row.id, { ...local, ...row, accountOwned: true, localThumbnail: local?.thumbnail });
    }
  }
  return [...all.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function isArchivedStatus(status) {
  return status === 'hidden' || status === 'withdrawn' || status === 'deleted' || status === 'merged';
}

function needsAttention(row, status, mine, loggedIn) {
  if (status === 'rejected' && mine?.aiRejected) return true;
  if (status === 'approved' && mine?.amendment?.state === 'rejected') return true;
  if (loggedIn && !row.accountOwned && row.ownerToken) return true;
  return false;
}

function matchesStatusFilter(row, status, mine, f, loggedIn) {
  if (!f) return true;
  if (f === 'attention') return needsAttention(row, status, mine, loggedIn);
  if (f === 'pending') return status === 'pending' || (status === 'approved' && mine?.amendment?.state === 'pending');
  if (f === 'archived') return isArchivedStatus(status);
  return status === f;
}

function resolveThumb(row, status, publicEntry, safePublic, nsfwVisible) {
  const localThumb = row.accountOwned ? row.localThumbnail : row.thumbnail;
  const safeThumb = row.ownerToken && localThumb?.length <= 24000 && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(localThumb);
  const privateThumb = row.accountOwned && (!row.nsfw || nsfwVisible) && (status === 'pending' || safePublic)
    && /^(?:https:\/\/|\/(?!\/))/.test(row.thumbnail || '') ? row.thumbnail : '';
  return privateThumb || ((status === 'pending' || safePublic) && !row.nsfw && safeThumb ? localThumb
    : (safePublic && /^https?:\/\//i.test(publicEntry?.image || '') ? publicEntry.image : ''));
}

function editorHtml(row, nsfwVisible) {
  const { data, draft } = editing;
  const full = data.scope === 'full';
  const hideNsfw = Boolean(data.nsfw && !nsfwVisible);
  const head = (key, label, inputId) => '<div class="owner-edit-head">' +
    (inputId ? '<label for="' + inputId + '">' + label + '</label>' : '<b>' + label + '</b>') +
    '<i class="owner-edit-mark" data-mark="' + key + '" hidden>已修改</i>' + (inputId ? '<span data-count="' + key + '"></span>' : '') + '</div>';
  const covers = data.images.length > 1 ? '<div class="sub-field">' + head('coverIndex', '封面') +
    '<div class="owner-edit-covers" role="group" aria-label="选择封面">' + data.images.map((src, index) =>
      '<button type="button" class="owner-edit-cover ui-press" data-cover="' + index + '" aria-pressed="' + (draft.coverIndex === index) +
      '" aria-label="第 ' + (index + 1) + ' 张设为封面">' + (!hideNsfw && editImage(src) || '<span>' + (index + 1) + '</span>') + '<i>封面</i></button>'
    ).join('') + '</div></div>' : '';
  const prompts = full ? '<div class="sub-field">' + head('prompt', '正向提示词', 'ownerEditPrompt') +
    '<textarea id="ownerEditPrompt" class="sleek-scroll mono" data-field="prompt" rows="4" maxlength="' + data.limits.prompt + '" aria-describedby="ownerEditPromptErr">' + escHtml(draft.prompt) + '</textarea>' +
    '<p id="ownerEditPromptErr" class="owner-edit-error" data-error="prompt"></p></div>' +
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
    '<div><h4>例图 ' + data.images.length + ' 张</h4><div class="owner-edit-locked-imgs">' + data.images.map((src, i) => '<span>' + (!hideNsfw && editImage(src) || '<em>' + (i + 1) + '</em>') + '</span>').join('') + '</div></div>' +
    (full ? '' : '<div><h4>正向提示词</h4><pre>' + escHtml(data.prompt) + '</pre></div>' +
      (data.negative ? '<div><h4>负面提示词</h4><pre>' + escHtml(data.negative) + '</pre></div>' : '')) +
    characters + '<p>' + lockedNote + '</p></div></details>';
  return '<form id="ownerEditForm" class="owner-edit" data-edit-form data-id="' + escHtml(row.id) + '" novalidate>' + covers +
    '<div class="sub-field">' + head('title', '作品标题', 'ownerEditTitle') +
    '<input type="text" id="ownerEditTitle" data-field="title" maxlength="' + data.limits.title + '" placeholder="留空时自动命名" value="' + escHtml(draft.title) + '"></div>' +
    '<div class="sub-field">' + head('category', '内容分类') + '<div class="sub-cat-list" role="group" aria-label="内容分类">' +
    COMMUNITY_CATEGORIES.map(cat => '<button type="button" class="sub-cat ui-press' + (draft.category === cat ? ' active' : '') + '" data-cat="' + escHtml(cat) +
      '" aria-pressed="' + (draft.category === cat) + '">' + escHtml(cat) + '</button>').join('') + '</div></div>' +
    '<div class="sub-field">' + head('tags', '话题标签', 'ownerEditTags') +
    '<input type="text" id="ownerEditTags" data-field="tags" maxlength="200" placeholder="多个标签用逗号分隔" aria-describedby="ownerEditTagsErr" value="' + escHtml(draft.tags) + '"><p id="ownerEditTagsErr" class="owner-edit-error" data-error="tags"></p></div>' +
    '<div class="sub-field">' + head('comment', '创作说明', 'ownerEditComment') +
    '<textarea id="ownerEditComment" class="sleek-scroll" data-field="comment" rows="3" maxlength="' + data.limits.comment + '" placeholder="写点生成思路或参数心得（可选）">' + escHtml(draft.comment) + '</textarea></div>' +
    prompts + byline + locked + '</form>';
}

// 打字时只刷新计数、已修改标记、底栏说明和保存按钮，不重绘整张抽屉。
function syncEditor() {
  const form = mask?.querySelector?.('[data-edit-form]');
  if (!form || !editing?.data || form.dataset?.id !== editing.id) return;
  const { data, draft } = editing;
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
  const noteEl = mask.querySelector('[data-edit-note]');
  if (noteEl) {
    noteEl.textContent = note.text;
    noteEl.classList?.toggle('is-review', note.review);
  }
  const busy = inFlight.has(editing.id);
  if (form.dataset.busy !== String(busy)) {
    form.dataset.busy = String(busy);
    const actionsHost = mask.querySelector('[data-drawer-edit-actions]');
    if (actionsHost) {
      const row = { id: editing.id };
      actionsHost.innerHTML = actionButton(row, 'cancel', '取消') + actionButton(row, 'save', '保存修改', 'is-primary owner-edit-save');
    }
    form.querySelectorAll('[data-field]').forEach(field => { field.readOnly = busy; });
    form.querySelectorAll('[data-cat], [data-cover], [data-anon]').forEach(button => { button.disabled = busy; });
  }
  const save = mask.querySelector('[data-owner-action="save"]');
  if (save && !busy) save.disabled = !changes.fromStart.length || Object.values(errors).some(Boolean);
}

function pickEditOption(button) {
  const { draft } = editing;
  if ('cat' in button.dataset) draft.category = button.dataset.cat;
  else if ('cover' in button.dataset) draft.coverIndex = Number(button.dataset.cover);
  else draft.anonymous = button.dataset.anon === '1';
  button.parentElement.querySelectorAll('button').forEach(item => {
    item.setAttribute('aria-pressed', String(item === button));
    if ('cat' in item.dataset) item.classList.toggle('active', item === button);
  });
  syncEditor();
}

function ensureMask() {
  if (mask?.isConnected) return mask;
  mask = document.createElement('div');
  mask.id = 'mySubmissionsPanel';
  mask.className = 'community-mask community-action-mask';
  mask.hidden = true;
  mask.setAttribute('role', 'dialog');
  mask.setAttribute('aria-modal', 'true');
  mask.setAttribute('aria-labelledby', 'mySubmissionsTitle');
  mask.innerHTML =
    '<div class="dialog-panel my-submissions-panel">' +
      '<header class="msb-head">' +
        '<div class="msb-head-left">' +
          '<h2 id="mySubmissionsTitle">我的投稿</h2>' +
          '<span class="msb-identity" data-ms-identity hidden></span>' +
        '</div>' +
        '<div class="msb-head-right">' +
          '<button type="button" class="ui-press msb-new-btn" data-ms-new-submit hidden>＋ 投稿</button>' +
          '<button type="button" class="ui-press msb-icon-btn" data-owner-action="refresh" aria-label="刷新投稿状态" title="刷新投稿状态">' + REFRESH_SVG + '</button>' +
          '<button class="ui-press dialog-close" type="button" data-my-submissions-close aria-label="关闭">×</button>' +
        '</div>' +
      '</header>' +
      // 统计、筛选和列表同在 msb-body 里：电脑上列表区单独滚动；窄屏整块一起滚，只留标题栏
      '<div class="msb-body">' +
      '<div class="msb-kpi-strip" role="group" aria-label="按状态筛选">' +
        '<button type="button" class="msb-kpi" data-owner-filter="" aria-pressed="true"><span>全部投稿</span><strong data-kpi-count="all">0</strong></button>' +
        '<button type="button" class="msb-kpi" data-owner-filter="approved" aria-pressed="false"><span>已公开</span><strong data-kpi-count="approved">0</strong></button>' +
        '<button type="button" class="msb-kpi" data-owner-filter="pending" aria-pressed="false"><span>待审核</span><strong data-kpi-count="pending">0</strong></button>' +
        '<button type="button" class="msb-kpi" data-owner-filter="attention" aria-pressed="false"><span>需处理</span><strong data-kpi-count="attention">0</strong></button>' +
      '</div>' +
      '<div class="msb-toolbar">' +
        '<div class="msb-filters" role="group" aria-label="更多状态与排序">' +
          '<button type="button" class="ui-press msb-filter-pill" data-owner-filter="rejected" aria-pressed="false"><span>未通过</span><span class="msb-filter-count" data-kpi-count="rejected">0</span></button>' +
          '<button type="button" class="ui-press msb-filter-pill" data-owner-filter="archived" aria-pressed="false"><span>已下架/撤回</span><span class="msb-filter-count" data-kpi-count="archived">0</span></button>' +
          '<div class="msb-seg-pills" data-ms-sort-group role="group" aria-label="排序方式">' +
            '<button type="button" class="msb-seg-btn" data-ms-sort="newest" aria-pressed="true">最新投稿</button>' +
            '<button type="button" class="msb-seg-btn" data-ms-sort="likes" aria-pressed="false">最多喜欢</button>' +
          '</div>' +
        '</div>' +
        '<div class="msb-tools-right">' +
          '<div class="msb-seg-pills" data-ms-zone-group role="group" aria-label="按分区筛选" hidden>' +
            '<button type="button" class="msb-seg-btn" data-ms-zone="" aria-pressed="true">全部</button>' +
            '<button type="button" class="msb-seg-btn" data-ms-zone="sfw" aria-pressed="false">常规</button>' +
            '<button type="button" class="msb-seg-btn is-nsfw" data-ms-zone="nsfw" aria-pressed="false">NSFW</button>' +
          '</div>' +
          '<div class="msb-search-wrap">' + SEARCH_SVG + '<input type="search" class="msb-search-input" data-ms-search placeholder="搜标题或分类" aria-label="搜索我的投稿"></div>' +
        '</div>' +
      '</div>' +
      '<div data-claim-card hidden></div>' +
      '<p data-claim-report role="status" hidden></p>' +
      '<div class="msb-stage">' +
        '<div class="msb-grid-wrap msb-scroll"><div class="my-submissions-list"></div></div>' +
        '<div class="msb-drawer-host" data-drawer-host></div>' +
      '</div>' +
      '</div>' +
      '<div class="msb-live-bar is-empty">' +
        '<span data-owner-message role="status" aria-live="polite"></span>' +
      '</div>' +
    '</div>';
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
      revision++;
      editing = null;
      drawerId = '';
      draftCache.clear();
      draftLoading.clear();
    },
  });
  document.addEventListener('account:changed', () => {
    const nextId = submissionAccountState().user?.id || null;
    if (nextId !== accountId) {
      revision++;
      editing = null;
      drawerId = '';
      cloudRows = null;
      claimReport = [];
      cloudError = '';
      draftCache.clear();
      draftLoading.clear();
      accountId = nextId;
      showMessage('');
      if (mask.classList?.contains('show')) void refreshStatus();
    }
    renderMySubmissions({ preserveEditor: true });
  });
  mask.addEventListener('click', onClick);
  mask.addEventListener('input', event => {
    const search = event.target.closest?.('[data-ms-search]');
    if (search) {
      searchQuery = search.value;
      renderMySubmissions({ preserveEditor: true });
      return;
    }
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
    const save = mask.querySelector('[data-owner-action="save"]');
    if (record && save && !save.disabled && save.getAttribute('aria-disabled') !== 'true') void saveEdit(record);
  });
  mask.addEventListener('keydown', event => {
    if (isGlobalShortcutBlocked(event, mask) || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      // 逐级收起：撤回确认 / 编辑表单 → 侧滑抽屉 → 主弹窗。
      if (editing) {
        if (!inFlight.has(editing.id)) cancelEditing();
      } else if (drawerId) {
        closeDrawer();
      } else {
        closeMask(mask);
      }
    } else trapFocus(event, mask);
  });
  return mask;
}

function showMessage(text, tone = '') {
  lastMessage = text || '';
  lastMessageTone = tone || '';
  const el = mask?.querySelector?.('[data-owner-message]');
  if (!el) return;
  el.textContent = lastMessage;
  // 没消息时底栏收成零高度；不用 hidden，播报区一直留在页面里，读屏才能播出新消息。
  el.parentElement?.classList?.toggle('is-empty', !lastMessage);
  el.classList?.toggle('is-ok', lastMessageTone === 'ok' && Boolean(lastMessage));
  el.classList?.toggle('is-warn', lastMessageTone === 'warn' && Boolean(lastMessage));
  el.classList?.toggle('is-error', lastMessageTone === 'error' && Boolean(lastMessage));
}

function openDrawer(id) {
  drawerId = id;
  const pub = getEntries().find(entry => String(entry.id ?? '') === id);
  previewIndex = Number.isInteger(pub?.coverIndex) && pub.coverIndex > 0 ? pub.coverIndex : 0;
  if (editing && editing.id !== id) editing = null;
  const record = records().find(row => row.id === id);
  renderMySubmissions();
  if (record) void prefetchDrawerDraft(record);
  mask?.querySelector?.('[data-ms-drawer-close]')?.focus({ preventScroll: true });
}

function closeDrawer() {
  const prevId = drawerId;
  drawerId = '';
  editing = null;
  renderMySubmissions();
  if (prevId) {
    mask?.querySelector?.('[data-ms-drawer="' + CSS.escape(prevId) + '"]')?.focus({ preventScroll: true });
  }
}

async function prefetchDrawerDraft(record) {
  const mine = currentMine(record);
  const status = mine?.status;
  if (status !== 'pending' || !(record.ownerToken || record.accountOwned)) return;
  const cached = draftCache.get(record.id);
  if (cached && cached.status === status) return;
  if (draftLoading.has(record.id)) return;
  const userId = accountId;
  draftLoading.add(record.id);
  try {
    const data = await ownerAction(record, 'draft');
    if (accountId !== userId) return;
    draftCache.set(record.id, { status: data.status, data });
    if (drawerId === record.id && !editing) renderMySubmissions({ preserveEditor: true });
  } catch { /* 查看态预读失败不影响基本状态和管理按钮 */ }
  finally { draftLoading.delete(record.id); }
}

async function onClick(event) {
  if (event.target.hasAttribute?.('data-drawer-backdrop')) {
    if (!editing || !inFlight.has(editing.id)) closeDrawer();
    return;
  }
  const newSubmitBtn = event.target.closest?.('[data-ms-new-submit]');
  if (newSubmitBtn && 'msNewSubmit' in (newSubmitBtn.dataset || {}) && openSubmit) {
    closeMask(mask, { historyMode: 'none' });
    openSubmit(newSubmitBtn);
    return;
  }
  const drawerClose = event.target.closest?.('[data-ms-drawer-close]');
  if (drawerClose && 'msDrawerClose' in (drawerClose.dataset || {})) {
    if (!editing || !inFlight.has(editing.id)) closeDrawer();
    return;
  }
  const drawerTrigger = event.target.closest?.('[data-ms-drawer]');
  if (drawerTrigger?.dataset?.msDrawer) {
    openDrawer(drawerTrigger.dataset.msDrawer);
    return;
  }
  const previewBtn = event.target.closest?.('[data-ms-preview-idx]');
  if (previewBtn?.dataset?.msPreviewIdx !== undefined) {
    previewIndex = Number(previewBtn.dataset.msPreviewIdx) || 0;
    renderMySubmissions({ preserveEditor: true });
    return;
  }
  const clearBtn = event.target.closest?.('[data-ms-clear-filters]');
  if (clearBtn && 'msClearFilters' in (clearBtn.dataset || {})) {
    filter = ''; zoneFilter = ''; searchQuery = '';
    const input = mask?.querySelector?.('[data-ms-search]');
    if (input && 'value' in input) input.value = '';
    renderMySubmissions();
    return;
  }
  const sortBtn = event.target.closest?.('[data-ms-sort]');
  if (sortBtn?.dataset?.msSort) {
    if (sortBy !== sortBtn.dataset.msSort) {
      sortBy = sortBtn.dataset.msSort;
      renderMySubmissions({ preserveEditor: true });
    }
    return;
  }
  const zoneBtn = event.target.closest?.('[data-ms-zone]');
  if (zoneBtn?.dataset?.msZone !== undefined) {
    if (zoneFilter !== zoneBtn.dataset.msZone) {
      zoneFilter = zoneBtn.dataset.msZone;
      renderMySubmissions({ preserveEditor: true });
    }
    return;
  }
  const filterButton = event.target.closest?.('[data-owner-filter]');
  if (filterButton?.dataset?.ownerFilter !== undefined) {
    const next = filterButton.dataset.ownerFilter;
    if (filter !== next) {
      filter = next;
      editing = null;
      renderMySubmissions();
      animateUi(mask.querySelector('.my-submissions-list'), [{ opacity: .65 }, { opacity: 1 }]);
    }
    return;
  }
  const claimButton = event.target.closest?.('[data-claim-action]');
  if (claimButton?.dataset?.claimAction) {
    if (claimButton.dataset.claimAction === 'login') {
      try { await loginForSubmissions(); } catch (error) { showMessage(error.message, 'error'); }
    } else if (claimButton.dataset.claimAction === 'retry') {
      await refreshStatus();
    } else if (claimButton.dataset.claimAction === 'claim') {
      await claimLocal();
    }
    return;
  }
  const option = event.target.closest?.('[data-edit-form] :is([data-cat], [data-cover], [data-anon])');
  if (option && ['cat', 'cover', 'anon'].some(key => key in option.dataset)) {
    if (!option.disabled && editing?.draft) pickEditOption(option);
    return;
  }
  const actionTarget = event.target.closest?.('[data-owner-action]');
  if (actionTarget?.dataset?.ownerAction) {
    const action = actionTarget.dataset.ownerAction;
    if (action === 'save' || actionTarget.getAttribute?.('aria-disabled') === 'true') return;
    if (action === 'refresh') {
      showMessage('');
      await refreshStatus();
      if (!cloudError && !lastMessage) showMessage('已刷新投稿状态', 'ok');
      return;
    }
    const record = records().find(row => row.id === actionTarget.dataset.id);
    if (!record || inFlight.has(record.id)) return;
    showMessage('');
    if (action === 'cancel') { cancelEditing(); return; }
    if (action === 'edit') { await openEditor(record); return; }
    if (action === 'withdraw' || action === 'dismiss') {
      drawerId = record.id;
      editing = { id: record.id, action };
      renderMySubmissions();
      const cancelBtn = mask.querySelector('.msb-drawer-foot [data-owner-action="cancel"]');
      cancelBtn?.focus({ preventScroll: true });
      animateUi(cancelBtn?.closest?.('.msb-drawer-foot'), [{ opacity: .65 }, { opacity: 1 }]);
      return;
    }
    if (['confirm-withdraw', 'confirm-dismiss', 'appeal', 'discard', 'restore'].includes(action)) await runOwnerAction(record, action);
    return;
  }
  const button = event.target.closest?.('[data-my-submission-id]');
  if (!button || button.disabled || openingEntry) return;
  const entry = getEntries().find(item => String(item.id) === button.dataset.mySubmissionId);
  if (!entry) return;
  openingEntry = true;
  button.setAttribute('aria-busy', 'true');
  try {
    if (await openEntry?.(entry, { consumeLayer: true }) !== false) closeMask(mask, { historyMode: 'none' });
  } finally {
    openingEntry = false;
    button.removeAttribute?.('aria-busy');
  }
}

function focusRowAction(id, action) {
  mask?.querySelector?.('[data-id="' + CSS.escape(id) + '"][data-owner-action="' + action + '"]:not(:disabled)')?.focus({ preventScroll: true });
}

function cancelEditing() {
  if (!editing) return;
  const { id, action } = editing;
  editing = null;
  renderMySubmissions();
  focusRowAction(id, action);
}

// 编辑：先在抽屉内打开编辑态并向服务器取最新值（公开稿有修改就从修改接着改）。
async function openEditor(record) {
  const userId = accountId;
  drawerId = record.id;
  editing = { id: record.id, action: 'edit', loading: true };
  inFlight.set(record.id, 'edit');
  renderMySubmissions();
  try {
    const data = await ownerAction(record, 'draft');
    if (accountId !== userId || editing?.id !== record.id || !editing.loading) return;
    draftCache.set(record.id, { status: data.status, data });
    const start = draftFrom(data);
    editing = { id: record.id, action: 'edit', data, start, draft: { ...start }, amendment: currentMine(record)?.amendment || null };
  } catch (error) {
    if (editing?.id === record.id && editing.loading) editing = null;
    if (accountId === userId) showMessage(error.message, 'error');
  } finally {
    inFlight.delete(record.id);
    if (mask.classList?.contains('show')) renderMySubmissions();
  }
  if (editing?.data && editing.id === record.id) {
    const form = mask.querySelector('[data-edit-form]');
    form?.querySelector('#ownerEditTitle')?.focus({ preventScroll: true });
    animateUi(form, [{ opacity: .55, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }]);
  }
}

// 移除或永久删除后，本机凭据、账号列表缓存和打开的详情一起清掉。
function dropRecord(id) {
  forgetOwnerRecord(id);
  forgetOwnedRecord(COMMUNITY_SUBMISSIONS_KEY, id);
  statuses.delete(id);
  draftCache.delete(id);
  if (cloudRows) cloudRows = cloudRows.filter(row => row.id !== id);
  if (drawerId === id) { drawerId = ''; editing = null; }
}

function applyOwnerUpdate(record, updated) {
  const local = ownerRecords().get(record.id);
  if (updated.status === 'withdrawn' && local?.thumbnail) saveOwnerRecord({ ...local, thumbnail: '' });
  if (local) statuses.set(record.id, updated);
  if (cloudRows) cloudRows = cloudRows.map(row => row.id === record.id ? { ...row, ...updated } : row);
  draftCache.delete(record.id);
  document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { id: record.id, status: updated.status } }));
}

async function saveEdit(record) {
  if (!editing?.data || editing.id !== record.id || inFlight.has(record.id)) return;
  const changes = editChanges();
  if (!changes.fromStart.length || Object.values(editErrors(changes)).some(Boolean)) return;
  const userId = accountId, editor = editing, { scope } = editing.data;
  const message = scope === 'amend' && changes.textEdited
    ? (changes.textDiff.length ? '已提交修改' : editor.amendment?.state === 'pending' ? '已撤销修改' : '已保存修改') : '已保存修改';
  inFlight.set(record.id, 'save');
  revision++;
  showMessage('');
  renderMySubmissions({ preserveEditor: true });
  let saved = false;
  try {
    const updated = await ownerAction(record, 'edit', { fields: editPayload(changes) });
    if (accountId !== userId) return;
    applyOwnerUpdate(record, updated);
    if (changes.fromStart.includes('coverIndex') && drawerId === record.id) previewIndex = changes.now.coverIndex;
    if (editing === editor) editing = null;
    if (!reducedMotion()) flashes.set(record.id, performance.now());
    showMessage(message, 'ok');
    saved = true;
  } catch (error) {
    if (accountId === userId) showMessage(error.message, 'error');
  } finally {
    inFlight.delete(record.id);
    renderMySubmissions({ preserveEditor: true });
  }
  if (!saved) return;
  if (!editing) focusRowAction(record.id, 'edit');
  if (changes.fromStart.includes('coverIndex') && record.accountOwned) void refreshStatus();
  if (drawerId === record.id) void prefetchDrawerDraft(record);
}

async function runOwnerAction(record, action) {
  const userId = accountId;
  const appealKey = currentMine(record)?.status === 'approved' ? record.id + ':amend' : record.id;
  inFlight.set(record.id, action);
  revision++;
  renderMySubmissions({ preserveEditor: true });
  try {
    const updated = await ownerAction(record, action.replace(/^confirm-/, ''));
    if (accountId !== userId) return;
    if (action === 'confirm-dismiss') {
      dropRecord(record.id);
      showMessage('已移除投稿', 'ok');
      return;
    }
    applyOwnerUpdate(record, updated);
    if (editing?.id === record.id) editing = null;
    if (!reducedMotion()) {
      if (action === 'appeal') freshAppeals.set(appealKey, performance.now());
      flashes.set(record.id, performance.now());
    }
    const msg = { appeal: '已请求人工复审', discard: '已放弃修改', 'confirm-withdraw': '已撤回投稿', restore: '已恢复投稿' }[action];
    showMessage(msg, action === 'confirm-withdraw' ? 'warn' : 'ok');
  } catch (error) {
    if (accountId !== userId) return;
    if (error.code === 'GONE') dropRecord(record.id);
    showMessage(error.message, 'error');
  } finally {
    inFlight.delete(record.id);
    renderMySubmissions({ preserveEditor: true });
  }
}

async function claimLocal() {
  const userId = submissionAccountState().user?.id;
  if (claimBusy || !cloudRows || !userId || userId !== accountId) return;
  claimBusy = true;
  claimReport = [];
  const pending = pendingClaimRecords(cloudRows);
  const titles = new Map(pending.map(row => [row.id, row.title]));
  let linkedAny = false;
  renderMySubmissions();
  try {
    await claimOwnerRecords(pending, userId, batch => {
      if (batch.some(row => row.status === 'linked')) linkedAny = true;
      if (accountId === userId) claimReport.push(...batch.map(row => ({ ...row, title: titles.get(row.id) })));
    });
  } catch (error) {
    if (accountId === userId) showMessage(error.message, 'error');
  } finally {
    if (linkedAny) {
      document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { claimed: true } }));
      showMessage('已将本机投稿加入账号', 'ok');
    }
    claimBusy = false;
    if (accountId === userId && mask.classList?.contains('show')) await refreshStatus();
    else if (mask.classList?.contains('show')) renderMySubmissions({ preserveEditor: true });
  }
}

function paintShellControls(counts, zoneOpen, likesEnabled) {
  const { available, user } = submissionAccountState();

  const identityEl = mask.querySelector('[data-ms-identity]');
  if (identityEl) {
    if (user) {
      const displayName = effectiveDisplayName(user.displayName, user.uid);
      const showUidSub = Boolean(user.uid && String(user.displayName || '').trim());
      identityEl.classList?.remove('is-guest');
      identityEl.innerHTML = bylineAvatarHtml(user, false) +
        '<span class="msb-identity-name">' + escHtml(displayName || user.emailMasked) + '</span>' +
        (showUidSub ? '<span class="msb-identity-sub">#' + escHtml(user.uid) + '</span>' : '');
      identityEl.hidden = false;
    } else if (available) {
      identityEl.classList?.add('is-guest');
      identityEl.textContent = '未登录';
      identityEl.hidden = false;
    } else {
      identityEl.hidden = true;
    }
  }

  const newBtn = mask.querySelector('[data-ms-new-submit]');
  if (newBtn) newBtn.hidden = !openSubmit;

  const refreshBtn = mask.querySelector('.msb-head [data-owner-action="refresh"]');
  if (refreshBtn) {
    refreshBtn.setAttribute('aria-busy', String(refreshing > 0));
    refreshBtn.innerHTML = (refreshing > 0 ? '<span class="ui-loader" aria-hidden="true"></span>' : '') + REFRESH_SVG;
  }

  for (const [key, val] of Object.entries(counts)) {
    const node = mask.querySelector('[data-kpi-count="' + key + '"]');
    if (node) node.textContent = String(val);
  }
  const attKpi = mask.querySelector('.msb-kpi[data-owner-filter="attention"]');
  attKpi?.classList?.toggle('is-danger', counts.attention > 0);

  mask.querySelectorAll('[data-owner-filter]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.ownerFilter === filter));
  });

  const sortGroup = mask.querySelector('[data-ms-sort-group]');
  if (sortGroup) {
    sortGroup.hidden = !likesEnabled;
    if (!likesEnabled && sortBy === 'likes') sortBy = 'newest';
    sortGroup.querySelectorAll?.('[data-ms-sort]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.msSort === sortBy));
    });
  }

  const zoneGroup = mask.querySelector('[data-ms-zone-group]');
  if (zoneGroup) {
    zoneGroup.hidden = !zoneOpen;
    if (!zoneOpen) zoneFilter = '';
    zoneGroup.querySelectorAll?.('[data-ms-zone]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.msZone === zoneFilter));
    });
  }

  const card = mask.querySelector('[data-claim-card]');
  if (card) {
    const button = (action, label, disabled = false) => '<button type="button" class="panel-action ui-press" data-claim-action="' + action + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
    let content = '';
    let warn = false;
    if (available) {
      if (!user) {
        warn = true;
        content = '<span><small>凭据保存在当前浏览器，登录后可跨设备管理投稿。</small></span>' + button('login', '登录');
      } else if (cloudError) {
        warn = true;
        content = '<span>' + escHtml(cloudError) + '</span>' + button('retry', '重新查询');
      } else if (!cloudRows) {
        content = '<span><span class="ui-loader" aria-hidden="true"></span>正在读取账号投稿…</span>';
      } else {
        const pending = pendingClaimRecords(cloudRows).length;
        if (pending) {
          content = '<span><b>本机有 ' + pending + ' 篇投稿未加入账号</b><small>加入账号后可跨设备管理，公开页面改用账号署名。</small></span>' +
            button('claim', claimBusy ? '正在加入…' : '加入账号', claimBusy);
        }
      }
    } else {
      warn = true;
      content = '<span><small>凭据保存在当前浏览器，清理浏览器数据后将无法管理投稿。</small></span>';
    }
    card.classList?.toggle('is-warn', warn);
    card.innerHTML = content;
    card.hidden = !content;
  }

  const report = mask.querySelector('[data-claim-report]');
  if (report) {
    report.textContent = claimReport.map(row => '《' + (row.title || row.id) + '》' + claimOutcomeLabel(row.status)).join('；');
    report.hidden = !claimReport.length;
  }

}

function appealState(key, at) {
  const elapsed = fxElapsed(freshAppeals, key, APPEAL_FX_MS);
  const fresh = elapsed >= 0 ? ' is-fresh" style="--appeal-elapsed:' + elapsed + 'ms' : '';
  return '<div class="owner-appeal-state"><span class="owner-appeal-done' + fresh + '">' + CHECK_SVG + '已请求人工复审</span>' +
    (formatDate(at) ? '<small>' + escHtml(formatDate(at)) + '</small>' : '') + '</div>';
}

// 维护者把这篇和同一作者的其它几篇合成了一张套图；广场显示那张套图，旧链接和收藏也跳到它。
function mergedCalloutHtml(into) {
  const others = Math.max(1, (Number(into?.count) || 2) - 1);
  const target = into?.id && getEntries().find(item => String(item.id) === String(into.id));
  return '<div class="msb-callout"><p>已和你的另外 ' + others + ' 篇合成一张套图' +
    (into?.title ? '「' + escHtml(into.title) + '」' : '') + '，广场上显示的是这张套图。</p>' +
    (target ? '<div class="msb-callout-actions"><button type="button" class="ui-press msb-btn is-sm" data-my-submission-id="' +
      escHtml(String(into.id)) + '">套图详情 ↗</button></div>' : '') + '</div>';
}

function drawerCalloutHtml(row, mine, status) {
  const reason = mine?.reason ? '理由：' + escHtml(mine.reason) : '';
  if (status === 'rejected' && mine?.aiRejected) {
    return '<div class="msb-callout owner-ai-review"><b>AI 机审未通过退回，未经人工审核</b>' +
      (reason ? '<p>' + reason + '</p>' : '') +
      '<small>如果认为 AI 误判，可请求人工复审。</small>' +
      '<div class="msb-callout-actions">' + actionButton(row, 'appeal', '请求人工复审', 'is-primary is-sm') + '</div></div>';
  }
  if (status === 'rejected') return reason ? '<div class="msb-callout is-danger"><p>' + reason + '</p></div>' : '';
  if (status === 'merged') return mergedCalloutHtml(mine?.mergedInto);
  if (status === 'approved' && mine?.amendment) {
    const am = mine.amendment;
    const amReason = am.reason ? '<p>理由：' + escHtml(am.reason) + '</p>' : '';
    if (am.state === 'rejected') {
      return '<div class="msb-callout owner-revision is-rejected"><b>' +
        (am.aiRejected ? '修改被 AI 机审退回，未经人工审核' : '修改未通过') + '</b>' + amReason +
        '<small>广场当前显示原版。</small>' +
        (am.aiRejected ? '<div class="msb-callout-actions">' + actionButton(row, 'appeal', '请求人工复审', 'is-primary is-sm') + '</div>' : '') + '</div>';
    }
    const stage = AMENDMENT_STAGES[am.stage];
    return '<div class="msb-callout owner-revision"><b>修改待审核' + (stage ? ' · ' + stage : '') + '</b>' +
      '<p>待审内容：' + escHtml(fieldNames(am.fields)) + '</p>' +
      '<small>广场继续显示原版，审核通过后更新。</small>' +
      (am.stage === 'appeal' && am.appealedAt ? appealState(row.id + ':amend', am.appealedAt) : '') + '</div>';
  }
  if (status === 'pending' && mine?.appealedAt && (mine.stage || 'appeal') === 'appeal') {
    return '<div class="msb-callout is-ok">' + appealState(row.id, mine.appealedAt) +
      '<small>维护者人工复审后公开或退回。</small></div>';
  }
  const note = STAGE_NOTES[status + ':' + (mine?.stage || '')];
  return note ? '<div class="msb-callout"><p>' + escHtml(note) + '</p></div>' : '';
}

function cardAlertStrip(row, mine, status, loggedIn) {
  if (status === 'rejected' && mine?.aiRejected) return { cls: 'is-danger', text: mine.reason ? '理由：' + mine.reason : '未经人工审核' };
  if (status === 'approved' && mine?.amendment?.state === 'rejected') return { cls: 'is-danger', text: '修改未通过 · 广场显示原版' };
  if (status === 'approved' && mine?.amendment?.state === 'pending') return { cls: 'is-warn', text: '修改待审核 · ' + fieldNames(mine.amendment.fields) };
  if (status === 'pending' && mine?.appealedAt && (mine.stage || 'appeal') === 'appeal') return { cls: 'is-ok', text: '已请求人工复审' };
  if (status === 'rejected' && mine?.reason) return { cls: 'is-danger', text: '理由：' + mine.reason };
  if (loggedIn && !row.accountOwned && row.ownerToken) return { cls: 'is-warn', text: '仅本机凭据 · 可加入账号' };
  return null;
}

function cardFooterButtons(row, mine, status, readable, title) {
  const canManage = Boolean(row.ownerToken || row.accountOwned) && status !== 'withdrawn' && status !== 'merged';
  const safeTitle = escHtml(title);
  if (!labels[status] && canManage) {
    return actionButton(row, 'refresh', '重新查询', 'is-sm') +
      '<button type="button" class="ui-press msb-btn is-sm" data-ms-drawer="' + escHtml(row.id) + '">查看</button>';
  }
  if (status === 'rejected' && mine?.aiRejected && canManage) {
    return actionButton(row, 'appeal', '请求复审', 'is-primary is-sm', 'aria-label="请求人工复审《' + safeTitle + '》"') +
      '<button type="button" class="ui-press msb-btn is-sm" data-ms-drawer="' + escHtml(row.id) + '">查看</button>';
  }
  if (readable) {
    return (canManage ? actionButton(row, 'edit', '编辑', 'is-sm', 'aria-label="编辑《' + safeTitle + '》"') : '') +
      '<button type="button" class="ui-press msb-btn is-sm" data-my-submission-id="' + escHtml(row.id) + '" aria-label="查看《' + safeTitle + '》词条详情">详情 ↗</button>';
  }
  if (['pending', 'approved'].includes(status) && canManage) {
    return actionButton(row, 'edit', '编辑', 'is-sm', 'aria-label="编辑《' + safeTitle + '》"') +
      '<button type="button" class="ui-press msb-btn is-sm" data-ms-drawer="' + escHtml(row.id) + '">管理</button>';
  }
  if (status === 'withdrawn' && (row.ownerToken || row.accountOwned)) {
    return (mine?.restorable ? actionButton(row, 'restore', '恢复', 'is-sm', 'aria-label="恢复《' + safeTitle + '》"') : '') +
      actionButton(row, 'dismiss', '移除', 'is-sm is-danger-ghost', 'aria-label="移除《' + safeTitle + '》"');
  }
  return '<button type="button" class="ui-press msb-btn is-sm" data-ms-drawer="' + escHtml(row.id) + '">查看</button>';
}

function renderDrawer(itemsById, zoneOpen, nsfwVisible, likesEnabled) {
  const host = mask?.querySelector?.('[data-drawer-host]');
  if (!host) return;
  const item = drawerId ? itemsById.get(drawerId) : null;
  if (!item) {
    drawerId = '';
    if (host.innerHTML) host.innerHTML = '';
    return;
  }
  const { row, mine, status, readable, publicEntry, safePublic, thumb, title, category, imageCount, anonymous, likeCount } = item;
  const canManage = Boolean(row.ownerToken || row.accountOwned) && status !== 'withdrawn' && status !== 'merged';
  const isEditing = Boolean(editing && editing.action === 'edit' && editing.id === row.id);
  const isWithdrawing = Boolean(editing && editing.action === 'withdraw' && editing.id === row.id);
  const isDismissing = Boolean(editing && editing.action === 'dismiss' && editing.id === row.id);
  const cachedDraft = draftCache.get(row.id)?.status === status ? draftCache.get(row.id).data : null;

  let bodyHtml = '';
  let footHtml = '';

  if (isEditing && editing.loading) {
    bodyHtml = '<div class="msb-loading-box"><span class="ui-loader" aria-hidden="true"></span><span>正在读取可编辑内容…</span></div>';
    footHtml = '<div class="msb-drawer-foot"><small class="msb-foot-note"></small><div class="msb-foot-actions">' +
      actionButton(row, 'cancel', '取消') + '</div></div>';
  } else if (isEditing && editing.data) {
    bodyHtml = editorHtml(row, nsfwVisible);
    footHtml = '<div class="msb-drawer-foot"><small class="msb-foot-note" data-edit-note></small>' +
      '<div class="msb-foot-actions" data-drawer-edit-actions>' +
        actionButton(row, 'cancel', '取消') +
        actionButton(row, 'save', '保存修改', 'is-primary owner-edit-save') +
      '</div></div>';
  } else {
    // 查看与管理态
    const hideNsfw = Boolean(row.nsfw && !nsfwVisible);
    const galleryImgs = hideNsfw ? []
      : safePublic && publicEntry?.images?.length ? publicEntry.images.map(img => img.path || img.thumb || img.image || img.file).filter(Boolean)
      : cachedDraft?.images?.length ? cachedDraft.images.filter(Boolean) : [];
    const activeIdx = galleryImgs.length ? Math.min(previewIndex, galleryImgs.length - 1) : 0;
    const heroImg = galleryImgs[activeIdx] || thumb;
    const zoneLabel = zoneOpen && row.accountOwned ? (row.nsfw ? (row.zoneMovedAt ? '已改投到 NSFW 区' : 'NSFW 区') : '常规区') : '';
    const metaChips = [
      category,
      zoneLabel,
      anonymous ? '匿名署名' : (row.accountOwned ? '账号署名' : '仅本机凭据'),
      formatDate(row.createdAt),
      readable && likesEnabled ? '♡ ' + likeCount : '',
    ].filter(Boolean);
    const filmstrip = galleryImgs.length > 1
      ? '<div class="msb-filmstrip" role="group" aria-label="切换例图预览">' + galleryImgs.map((src, i) =>
          '<button type="button" class="msb-film-btn ui-press" data-ms-preview-idx="' + i + '" aria-pressed="' + (i === activeIdx) + '" aria-label="预览第 ' + (i + 1) + ' 张">' +
          '<img src="' + escHtml(src) + '" alt="" loading="lazy"></button>'
        ).join('') + '</div>' : '';

    const tags = publicEntry?.communityTags || cachedDraft?.fields?.tags || [];
    const comment = publicEntry?.note ?? cachedDraft?.fields?.comment ?? mine?.comment ?? '';
    const promptText = publicEntry?.tags || cachedDraft?.prompt || '';
    const negativeText = publicEntry?.negative || cachedDraft?.negative || '';
    const charCount = publicEntry?.characterPrompts?.length || cachedDraft?.characters || 0;

    bodyHtml =
      '<div class="msb-hero">' +
        '<div class="msb-hero-thumb">' +
          (heroImg ? '<img src="' + escHtml(heroImg) + '" alt="">'
            : '<div class="placeholder' + (hideNsfw ? ' is-nsfw-veil' : '') + '">' + (hideNsfw ? 'NSFW' : '◇') + '</div>') +
        '</div>' +
        '<div class="msb-hero-copy">' +
          '<div class="msb-hero-title"><h4>' + escHtml(title) + '</h4>' +
            '<em class="msb-badge state-' + escHtml(status || 'unknown') + '">' + escHtml(stateLabel(status, mine) || mine?.error || '查询中…') + '</em></div>' +
          '<div class="msb-meta-pills">' +
            metaChips.map(m => '<span class="msb-meta-chip' + (m.includes('NSFW') ? ' is-nsfw' : '') + '">' + escHtml(m) + '</span>').join('') +
            (imageCount > 1 ? '<span class="msb-meta-chip">' + imageCount + ' 张图</span>' : '') +
            (readable ? '<button type="button" class="ui-press msb-btn is-sm" data-my-submission-id="' + escHtml(row.id) + '">词条详情 ↗</button>' : '') +
          '</div>' + filmstrip +
        '</div>' +
      '</div>' +
      drawerCalloutHtml(row, mine, status) +
      (tags.length || comment ? '<div class="msb-info-block"><h5>话题标签与创作说明</h5>' +
        (tags.length ? '<div class="msb-tags">' + tags.map(t => '<span class="msb-tag">#' + escHtml(t) + '</span>').join('') + '</div>' : '') +
        (comment ? '<p class="msb-comment">' + escHtml(comment) + '</p>' : '') + '</div>' : '') +
      (promptText ? '<div class="msb-info-block"><h5>正向提示词' + (charCount ? '（另含 ' + charCount + ' 组角色提示词）' : '') + '</h5>' +
        '<pre class="msb-prompt-pre">' + escHtml(promptText) + '</pre>' +
        (negativeText ? '<h5>负面提示词</h5><pre class="msb-prompt-pre">' + escHtml(negativeText) + '</pre>' : '') + '</div>' : '');

    if (isWithdrawing) {
      footHtml = '<div class="msb-drawer-foot">' +
        '<small class="msb-foot-note is-danger" id="msbWithdrawWarn">' +
          (status === 'approved' ? '撤回后从广场移除，恢复需重新审核。' : status === 'pending' ? '撤回后停止审核，恢复需重新审核。' : '撤回后无法恢复。') + '</small>' +
        '<div class="msb-foot-actions">' +
          actionButton(row, 'cancel', '取消') +
          actionButton(row, 'confirm-withdraw', '确认撤回', 'is-danger', 'aria-describedby="msbWithdrawWarn"') +
        '</div></div>';
    } else if (canManage) {
      footHtml = '<div class="msb-drawer-foot">' +
        '<div class="msb-foot-actions">' + actionButton(row, 'withdraw', '撤回投稿', 'is-danger-ghost', 'aria-label="撤回《' + escHtml(title) + '》"') + '</div>' +
        '<div class="msb-foot-actions">' +
          (status === 'approved' && mine?.amendment ? actionButton(row, 'discard', '放弃修改') : '') +
          (['pending', 'approved'].includes(status) ? actionButton(row, 'edit', '编辑投稿', 'is-primary', 'aria-label="编辑《' + escHtml(title) + '》"') : '') +
        '</div></div>';
    } else if (isDismissing) {
      footHtml = '<div class="msb-drawer-foot">' +
        '<small class="msb-foot-note is-danger" id="msbDismissWarn">从列表移除后无法恢复。</small>' +
        '<div class="msb-foot-actions">' +
          actionButton(row, 'cancel', '取消') +
          actionButton(row, 'confirm-dismiss', '确认移除', 'is-danger', 'aria-describedby="msbDismissWarn"') +
        '</div></div>';
    } else if (status === 'withdrawn' && (row.ownerToken || row.accountOwned)) {
      footHtml = '<div class="msb-drawer-foot"><div class="msb-foot-actions">' +
        actionButton(row, 'dismiss', '移除', 'is-danger-ghost', 'aria-label="移除《' + escHtml(title) + '》"') + '</div>' +
        (mine?.restorable ? '<div class="msb-foot-actions">' + actionButton(row, 'restore', '恢复投稿', 'is-primary', 'aria-label="恢复《' + escHtml(title) + '》"') + '</div>' : '') +
        '</div>';
    }
  }

  const headTitle = (isEditing ? '编辑 · ' : '') + title;
  host.innerHTML =
    '<div class="msb-drawer-scrim" data-drawer-backdrop>' +
      '<aside class="msb-drawer" aria-label="投稿详情">' +
        '<div class="msb-drawer-head">' +
          '<h3>' + escHtml(headTitle) + '</h3>' +
          '<button type="button" class="ui-press dialog-close" data-ms-drawer-close aria-label="收起详情">×</button>' +
        '</div>' +
        '<div class="msb-drawer-body msb-scroll">' + bodyHtml + '</div>' +
        footHtml +
      '</aside>' +
    '</div>';
}

export function renderMySubmissions({ preserveEditor = false } = {}) {
  const root = ensureMask();
  const list = root.querySelector('.my-submissions-list');
  const gridWrap = root.querySelector('.msb-grid-wrap');
  const prevGridScroll = gridWrap?.scrollTop || 0;
  const msbBody = root.querySelector('.msb-body');
  const prevBodyScroll = msbBody?.scrollTop || 0;
  const prevDrawerBody = root.querySelector('.msb-drawer-body');
  const prevDrawerScroll = prevDrawerBody?.scrollTop || 0;

  const focused = document.activeElement;
  const ownerButton = focused?.closest?.('[data-owner-action], [data-my-submission-id]');
  const claimAction = focused?.dataset?.claimAction;

  // 重绘时把正在编辑的表单节点原样搬回去，光标、选区和滚动位置都不丢。
  const form = preserveEditor && editing?.data ? root.querySelector('[data-edit-form]') : null;
  const focusInForm = form?.contains?.(focused) ? focused : null;

  const rows = records();
  const entries = new Map(getEntries().map(entry => [String(entry.id ?? ''), entry]));
  const communityMeta = communitySource.peek();
  const zoneOpen = communityMeta?.communityFeatures?.nsfwZone === true;
  const likesEnabled = communityMeta?.communityFeatures?.likes !== false;
  const nsfwVisible = zoneOpen && state.allowNsfw;
  const loggedIn = Boolean(submissionAccountState().user);

  document.querySelectorAll('[data-my-submissions-count]').forEach(node => {
    node.textContent = rows.length ? String(rows.length) : '';
    node.hidden = !rows.length;
  });

  const managed = rows.filter(row => row.ownerToken || row.accountOwned);
  const legacy = rows.filter(row => !row.ownerToken && !row.accountOwned);

  const items = managed.map(row => {
    const mine = currentMine(row);
    const status = mine?.status;
    if (editing?.data && editing.id === row.id) {
      if (labels[status] && status !== editing.data.status && !inFlight.has(row.id)) {
        editing = null;
        showMessage('审核状态刚刚变化，修改未保存，重新点「编辑」', 'warn');
      } else {
        editing.amendment = mine?.amendment || null;
      }
    }
    const readable = status === 'approved' && entries.has(row.id);
    const publicEntry = entries.get(row.id);
    const safePublic = readable && !isR18gEntry(publicEntry) && (nsfwVisible || (!isEntryNsfw(publicEntry) && !publicEntry.nsfw
      && !(publicEntry.path || []).some(part => /nsfw|r18/i.test(part))));
    const thumb = resolveThumb(row, status, publicEntry, safePublic, nsfwVisible);
    const title = mine?.title || row.title || '未命名投稿';
    const category = mine?.category || publicEntry?.path?.[0] || '';
    const imageCount = Number(mine?.imageCount) || publicEntry?.images?.length || 0;
    const anonymous = typeof mine?.anonymous === 'boolean' ? mine.anonymous : false;
    const likeCount = Number(publicEntry?.likeCount) || 0;
    return { row, mine, status, readable, publicEntry, safePublic, thumb, title, category, imageCount, anonymous, likeCount };
  });

  const counts = {
    all: items.length,
    approved: items.filter(it => it.status === 'approved').length,
    pending: items.filter(it => matchesStatusFilter(it.row, it.status, it.mine, 'pending', loggedIn)).length,
    attention: items.filter(it => needsAttention(it.row, it.status, it.mine, loggedIn)).length,
    rejected: items.filter(it => it.status === 'rejected').length,
    archived: items.filter(it => isArchivedStatus(it.status)).length,
  };

  paintShellControls(counts, zoneOpen, likesEnabled);

  const q = searchQuery.trim().toLowerCase();
  let visibleItems = items.filter(it => {
    if (!matchesStatusFilter(it.row, it.status, it.mine, filter, loggedIn)) return false;
    if (zoneOpen && zoneFilter === 'sfw' && it.row.nsfw) return false;
    if (zoneOpen && zoneFilter === 'nsfw' && !it.row.nsfw) return false;
    if (q) {
      const hay = [it.title, it.category, it.mine?.comment, ...(it.publicEntry?.communityTags || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (likesEnabled && sortBy === 'likes') {
    visibleItems = [...visibleItems].sort((a, b) => b.likeCount - a.likeCount || b.row.createdAt - a.row.createdAt);
  }

  const cards = visibleItems.map(it => {
    const { row, mine, status, readable, thumb, title, category, imageCount, likeCount } = it;
    const text = stateLabel(status, mine) || mine?.error || '查询中…';
    const flash = fxElapsed(flashes, row.id, FLASH_MS);
    const hideNsfw = Boolean(row.nsfw && !nsfwVisible && ['pending', 'approved'].includes(status));
    const alert = cardAlertStrip(row, mine, status, loggedIn);
    const meta = [
      category,
      formatShortDate(row.createdAt),
      readable && likesEnabled ? '♡ ' + likeCount : '',
    ].filter(Boolean).join(' · ');

    const mediaContent = thumb
      ? '<img class="compose-owner-thumb" loading="lazy" decoding="async" src="' + escHtml(thumb) + '" alt="">'
      : '<i class="compose-owner-thumb placeholder' + (hideNsfw ? ' is-nsfw-veil' : '') + '" aria-hidden="true">' + (hideNsfw ? 'NSFW' : '◇') + '</i>';

    const topRightBadges = (zoneOpen && row.accountOwned && row.nsfw ? '<span class="msb-media-pill is-nsfw">NSFW</span>' : '') +
      (imageCount > 1 ? '<span class="msb-media-pill">' + imageCount + ' 图</span>' : '');

    return '<article class="compose-owner-record msb-card' + (drawerId === row.id ? ' is-selected' : '') +
      (flash >= 0 ? ' is-flash" style="--flash-elapsed:' + flash + 'ms' : '') + '">' +
      '<button type="button" class="msb-card-media" data-ms-drawer="' + escHtml(row.id) + '" aria-label="查看《' + escHtml(title) + '》">' +
        mediaContent +
        '<em class="msb-media-status state-' + escHtml(status || 'unknown') + (readable ? ' is-published' : '') + '"><i class="msb-media-dot" aria-hidden="true"></i>' + escHtml(text) + '</em>' +
        (topRightBadges ? '<span class="msb-media-badges">' + topRightBadges + '</span>' : '') +
      '</button>' +
      '<div class="msb-card-title-wrap"><h3 class="msb-card-title">' + escHtml(title) + '</h3></div>' +
      '<div class="msb-card-body">' +
        '<div class="msb-card-meta">' + escHtml(meta) + '</div>' +
        (alert ? '<div class="msb-card-strip ' + alert.cls + '">' + escHtml(alert.text) + '</div>' : '') +
      '</div>' +
      '<div class="msb-card-foot">' + cardFooterButtons(row, mine, status, readable, title) + '</div>' +
    '</article>';
  }).join('');

  const oldLinks = legacy.filter(row => !filter || (filter === 'approved' && entries.has(row.id))).map(row => {
    const readable = entries.has(row.id);
    return '<button type="button" class="ui-press' + (readable ? ' is-published' : '') + '" data-my-submission-id="' + escHtml(row.id) + '"' + (readable ? '' : ' disabled') + '>' +
      escHtml(row.title || '未命名投稿') + ' · ' + (readable ? '已公开' : '尚未公开') + '</button>';
  }).join('');
  const footnote = oldLinks ? '<aside class="my-submissions-footnote"><p>更早的投稿没有管理凭据，不能编辑或撤回。</p>' + oldLinks + '</aside>' : '';
  const waitingForAccount = loggedIn && !cloudRows && !cloudError;
  const hasAnyFilter = Boolean(filter || zoneFilter || q);
  const empty = waitingForAccount ? ''
    : '<div class="my-submissions-empty"><h3>' + (hasAnyFilter ? '当前筛选下没有投稿' : '暂无投稿记录') + '</h3>' +
      (hasAnyFilter ? '' : '<p>提交投稿后，作品和审核进度会显示在这里。</p>') +
      (hasAnyFilter ? '<button type="button" class="ui-press msb-btn" data-ms-clear-filters>查看全部</button>'
        : (openSubmit ? '<button type="button" class="ui-press msb-btn is-primary" data-ms-new-submit>＋ 投稿</button>' : '')) +
      '</div>';

  const gridHtml = cards ? '<div class="msb-grid">' + cards + '</div>' : '';
  list.innerHTML = (gridHtml + footnote) || empty;

  const itemsById = new Map(items.map(it => [it.row.id, it]));
  renderDrawer(itemsById, zoneOpen, nsfwVisible, likesEnabled);

  if (form && editing?.data) {
    const replacement = root.querySelector('[data-edit-form]');
    if (replacement?.dataset?.id === form.dataset?.id) {
      replacement.replaceWith(form);
      if (focusInForm?.isConnected) focusInForm.focus({ preventScroll: true });
    }
  }
  if (gridWrap && prevGridScroll) gridWrap.scrollTop = prevGridScroll;
  if (msbBody && prevBodyScroll) msbBody.scrollTop = prevBodyScroll;
  const nextDrawerBody = root.querySelector('.msb-drawer-body');
  if (preserveEditor && nextDrawerBody && prevDrawerScroll) nextDrawerBody.scrollTop = prevDrawerScroll;

  syncEditor();

  if (ownerButton && !ownerButton.isConnected) {
    const id = CSS.escape(ownerButton.dataset.id || ownerButton.dataset.mySubmissionId || '');
    const action = ownerButton.dataset.ownerAction;
    const rowButton = name => root.querySelector('[data-id="' + id + '"][data-owner-action="' + name + '"]:not(:disabled)');
    const rowAction = action && (rowButton(action) || (action.startsWith('confirm-') && rowButton(action.slice(8))));
    const next = rowAction || root.querySelector('[data-id="' + id + '"]:not(:disabled), [data-my-submission-id="' + id + '"]:not(:disabled)');
    (next || root.querySelector('[data-owner-filter][aria-pressed="true"]'))?.focus?.({ preventScroll: true });
  } else if (claimAction && !focused?.isConnected) {
    (root.querySelector('[data-claim-action="' + claimAction + '"]:not(:disabled)') || root.querySelector('[data-owner-filter][aria-pressed="true"]'))?.focus?.({ preventScroll: true });
  }
}

async function refreshStatus() {
  refreshing++;
  renderMySubmissions({ preserveEditor: true });
  try { await updateStatus(); }
  finally {
    refreshing--;
    if (mask?.classList?.contains('show')) renderMySubmissions({ preserveEditor: true });
  }
}

async function updateStatus() {
  const version = ++revision, userId = submissionAccountState().user?.id || null;
  if (userId !== accountId) { cloudRows = null; claimReport = []; draftCache.clear(); }
  accountId = userId;
  cloudError = '';
  if (userId) {
    try {
      const loaded = await listAccountSubmissions({ expectedUserId: userId });
      if (version !== revision || submissionAccountState().user?.id !== userId) return;
      cloudRows = loaded;
    } catch (error) {
      if (version !== revision) return;
      cloudError = error.message;
    }
  }
  const cloudIds = new Set((cloudRows || []).map(row => row.id));
  const queue = [...ownerRecords().values()].filter(row => !cloudIds.has(row.id));
  const gone = [];
  renderMySubmissions({ preserveEditor: true });
  async function next() {
    while (queue.length && version === revision) {
      const row = queue.shift();
      try {
        const status = await ownerAction(row, 'status');
        // 在别的浏览器里移除过的稿，这里的凭据也删掉。
        if (status.dismissed) { dropRecord(row.id); continue; }
        if (status.status === 'withdrawn' && row.thumbnail) saveOwnerRecord({ ...row, thumbnail: '' });
        if (version === revision && !inFlight.has(row.id)) statuses.set(row.id, status);
      } catch (error) {
        if (error.code === 'GONE') {
          // 账号列表也不再列永久删除的稿，本机这份凭据一并删掉。
          dropRecord(row.id);
          gone.push(row.title || '未命名投稿');
        } else if (version === revision && !statuses.has(row.id)) statuses.set(row.id, { error: '状态暂不可用' });
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  if (gone.length) showMessage(gone.map(title => '《' + title + '》').join('') + '已被永久删除，已从列表移除');
  if (version === revision) renderMySubmissions({ preserveEditor: true });
}

export function refreshOpenMySubmissions() {
  if (!mask?.classList?.contains('show') || document.hidden) return;
  renderMySubmissions({ preserveEditor: true });
  if (!refreshing && !claimBusy && !inFlight.size && (submissionAccountState().user || ownerRecords().size)) {
    void refreshStatus();
  }
}

export function openMySubmissions(trigger = document.activeElement, options = {}) {
  editing = null;
  drawerId = '';
  previewIndex = 0;
  filter = '';
  zoneFilter = '';
  sortBy = 'newest';
  searchQuery = '';
  claimReport = [];
  cloudRows = null;
  cloudError = '';
  draftCache.clear();
  draftLoading.clear();
  accountId = submissionAccountState().user?.id || null;
  const input = mask?.querySelector?.('[data-ms-search]');
  if (input && 'value' in input) input.value = '';
  showMessage('');
  renderMySubmissions();
  openMask(ensureMask(), trigger, options);
}

export function initMySubmissions(options = {}) {
  getEntries = typeof options.getEntries === 'function' ? options.getEntries : getEntries;
  openEntry = typeof options.openEntry === 'function' ? options.openEntry : openEntry;
  openSubmit = typeof options.openSubmit === 'function' ? options.openSubmit : openSubmit;
  renderMySubmissions();
}
